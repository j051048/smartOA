package cn.campus.office.platform;

import java.time.*;
import java.util.List;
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
    WorkbenchApi(ClaimAccess access,ScheduleService schedules,RepairOrders repairs,LeaveService leaves,
                 AnnouncementService announcements,MeetingService meetings,MeetingTasks tasks,BookingService bookings,FoodService food,MealService meals,
                 AgentCredits credits,PurchaseBook purchases,TravelBook travel,OfficeStore store) {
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
                     List<MeetingTasks.Row> meetingTasks,List<TravelBook.Row> travels,LatestDraft latestDraft) {}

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
    @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public Workbench read(@AuthenticationPrincipal Ticket ticket) {
        var actor=ticket.user();
        var today=LocalDate.now(ZoneId.of("Asia/Shanghai"));
        var claims=access.desk(actor);
        return new Workbench(today.toString(),claims.stream().filter(DeskClaim::canDecide).toList(),
            claims.stream().filter(c->!c.canDecide()).toList(),schedules.tasks(actor),schedules.todayCount(actor,today),
            repairs.list(actor,true),leaves.list(actor,true),announcements.inbox(actor,true),meetings.mine(actor,true),
            bookings.list(actor,true),food.desk(actor),meals.desk(actor),credits.desk(actor,today),purchases.list(actor,true),
            tasks.list(actor,true),travel.list(actor,true),latestDraft(actor));
    }
}
