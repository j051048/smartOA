package cn.campus.office.platform;

import java.time.*;
import java.util.*;
import java.util.function.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.ClaimAccess.DeskClaim;
import cn.campus.office.platform.OfficeSecurity.Ticket;

@RestController @Profile("local")
class WorkbenchApi {
    private final ClaimAccess access;
    private final ScheduleService schedules;
    private final RepairOrders repairs;
    private final LeaveService leaves;
    private final AnnouncementService announcements;
    private final MeetingService meetings;
    private final MeetingTasks tasks;
    private final BookingService bookings;
    private final FoodService food;
    private final MealService meals;
    private final AgentCredits credits;
    private final PurchaseBook purchases;
    private final TravelBook travel;
    private final OfficeStore store;
    private final DashboardReads reads;
    WorkbenchApi(ClaimAccess access,ScheduleService schedules,RepairOrders repairs,LeaveService leaves,
                 AnnouncementService announcements,MeetingService meetings,MeetingTasks tasks,BookingService bookings,FoodService food,MealService meals,
                 AgentCredits credits,PurchaseBook purchases,TravelBook travel,OfficeStore store,DashboardReads reads) {
        this.reads=reads;
        this.store=store;
        this.travel=travel;
        this.purchases=purchases;
        this.credits=credits;
        this.meals=meals;
        this.food=food;
        this.bookings=bookings;
        this.meetings=meetings; this.tasks=tasks;
        this.announcements=announcements;
        this.leaves=leaves;
        this.access=access; this.repairs=repairs;
        this.schedules=schedules;
    }

    record Workbench(String today,List<DeskClaim> pending,List<DeskClaim> mine,List<Schedule> tasks,int todayCount,
                     List<RepairOrders.Row> repairs,List<LeaveService.Row> leaves,List<AnnouncementService.InboxRow> announcements,
                     List<MeetingService.MeetingRow> meetings,List<BookingService.BookingRow> bookings,List<FoodService.Row> food,
                     List<MealService.Shift> meals,AgentCredits.Wallet agentWallet,List<PurchaseBook.Row> purchases,
                     List<MeetingTasks.Row> meetingTasks,List<TravelBook.Row> travels,LatestDraft latestDraft,List<ClaimAccess.ReviewDay> reviewDays,
                     ClaimAccess.ClaimTotals claimTotals) {}

    record LatestDraft(long id,String title,String category,String updatedAt,boolean returned) {}

    // ix_draft_inbox also resolves ties by id. Reopen by id to read the latest authorized version.
    private LatestDraft latestDraft(OfficeStore.Account actor) {
        if(!actor.has("teacher") || actor.has("administrator") || actor.has("super_admin") || actor.repairWorker())
            return null;
        return store.db.query("""
            SELECT id,form_json->>'$.title',form_json->>'$.category',updated_at,previous_id IS NOT NULL
              FROM campus_claim_draft
             WHERE school_id=1 AND owner_id=? AND state='active'
             ORDER BY updated_at DESC,id DESC LIMIT 1
            """,(r,n)->new LatestDraft(r.getLong(1),r.getString(2),r.getString(3),
                r.getTimestamp(4).toInstant().toString(),r.getBoolean(5)),actor.id()).stream().findFirst().orElse(null);
    }

    @GetMapping("/api/v1/workbench")
    public Object read(@AuthenticationPrincipal Ticket ticket,@RequestParam(defaultValue="full") String view,
                       @RequestParam(defaultValue="") String q,@RequestParam(defaultValue="") String types) {
        return "home".equals(view) ? reads.home(ticket,()->load(ticket,view,q,types)) :
            reads.snapshot(()->load(ticket,view,q,types));
    }
    private Object load(Ticket ticket,String view,String q,String types) {
        var actor=ticket.user();
        var today=LocalDate.now(ZoneId.of("Asia/Shanghai"));
        if("search".equals(view)) return search(actor,today,q,types);
        if(!Set.of("home","full").contains(view)) throw OfficeError.invalid("请选择工作台视图");
        boolean home="home".equals(view);
        var page=access.desk(actor,home);
        var claims=page.rows();
        boolean trim=home && actor.has("teacher") && AnnouncementRules.eligible(actor);
        return new Workbench(today.toString(),claims.stream().filter(DeskClaim::canDecide).toList(),
            claims.stream().filter(c->!c.canDecide()).toList(),schedules.tasks(actor),schedules.todayCount(actor,today),
            recent(trim,repairs.list(actor,true),RepairOrders.Row::createdAt,
                r->r.mine() && !r.todo() && Set.of("closed","submitted","rejected").contains(r.state())),
            recent(trim,leaves.list(actor,true),LeaveService.Row::createdAt,
                r->r.mine() && !r.todo() && Set.of("closed","withdrawn","returned").contains(r.state())),
            announcements.inbox(actor,true),meetings.mine(actor,true),
            recent(trim,bookings.list(actor,true),BookingService.BookingRow::createdAt,
                r->r.mine() && !r.todo() && Set.of("completed","cancelled","expired","returned").contains(r.state())),
            recent(trim,food.desk(actor),FoodService.Row::createdAt,
                r->r.mine() && !r.todo() && Set.of("recorded","done").contains(r.state())),
            meals.desk(actor),credits.desk(actor,today),
            recent(trim,purchases.list(actor,true),PurchaseBook.Row::createdAt,
                r->r.mine() && !r.todo() && Set.of("closed","cancelled","rejected").contains(r.state())),
            tasks.list(actor,true),
            recent(trim,travel.list(actor,true),TravelBook.Row::createdAt,
                r->r.mine() && !r.todo() && Set.of("closed","cancelled","rejected").contains(r.state())),
            latestDraft(actor),access.reviewDays(actor,today),page.totals());
    }

    // Preserve every task, current application and unknown state. Only completed owner history is
    // shortened on the teacher's home screen. Preserve original order, including equal timestamps.
    static <T> List<T> recent(boolean home,List<T> rows,Function<T,String> created,Predicate<T> history) {
        if(!home || rows.size()<=4) return rows;
        var keep=new HashSet<>(rows.stream().filter(history)
            .sorted(Comparator.comparing(created,Comparator.reverseOrder())).limit(4).toList());
        return rows.stream().filter(row->!history.test(row) || keep.contains(row)).toList();
    }

    // A requested group only narrows the authenticated role and module predicates. Reuse the same scoped
    // lists as each domain. No details, rosters, contract bodies, attachments or opinions in search.
    private DeskSearch.Result search(OfficeStore.Account actor,LocalDate today,String q,String types) {
        var results=new DeskSearch(q,types);
        if(!actor.enabled()) throw OfficeError.forbidden();
        boolean manage=AnnouncementRules.canManage(actor),business=AnnouncementRules.eligible(actor);
        results.add("task",()->schedules.personal(actor,new Schedule.Range(today.minusDays(30),today.plusDays(30))));
        results.add("repair",()->repairs.list(actor,false));
        if(business || manage) {
            results.add("booking",()->bookings.list(actor,false));
            results.add("announcement",()->manage?announcements.sent(actor):announcements.inbox(actor,false));
            results.add("meeting",()->manage?meetings.hosted(actor):meetings.mine(actor,false));
            results.add("followup",()->tasks.list(actor,false));
        }
        if(business) {
            if(actor.has("teacher") || actor.has("department_head") || actor.has("supervising_leader") || actor.has("school_leader"))
                results.add("leave",()->leaves.list(actor,false));
            results.addQueue(()->access.searchDesk(actor,results.literals(),false));
            results.add("claim",()->access.searchDesk(actor,results.literals(),true));
        }
        if(FoodFlow.member(actor) && results.wantsOptional()) {
            var modules=SchoolModules.current(store);
            if(modules.food()) results.add("food",()->food.history(actor));
            if(modules.meals()) results.add("meal",()->meals.history(actor));
            if(modules.purchases()) results.add("purchase",()->purchases.list(actor,false));
            if(modules.budgets()) results.add("travel",()->travel.list(actor,false));
        }
        return results.result();
    }
}
