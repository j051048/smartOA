package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.AnnouncementRules.Person;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.RepairFlow.Role;
import cn.campus.office.platform.RepairOrders.Job;
import cn.campus.office.reimbursement.ApprovalRound;

/** Enqueue inside the business transaction. Messages contain fixed labels only. */
@Service @Profile("local")
class WxEvents {
    private final OfficeStore store;
    private final WxInbox inbox;
    private final RepairProviders providers;
    private final RepairOfficial official;
    private final WxPaymentMessages payments;
    private final NamedParameterJdbcTemplate jdbc;

    WxEvents(OfficeStore store,WxInbox inbox,RepairProviders providers,RepairOfficial official,WxPaymentMessages payments) {
        this.payments=payments;
        this.official=official;
        this.store=store; this.inbox=inbox; this.providers=providers;
        this.jdbc=new NamedParameterJdbcTemplate(store.db);
    }

    void claim(long recipient,long id,long stage,String action) {
        if(!"pending".equals(action) && store.accounts(recipient).stream().noneMatch(a->a.enabled() && a.has("teacher")))
            return;
        String step=ApprovalRound.steps().get((int)stage-1);
        String key=action+"-"+stage;
        switch(action) {
            case "pending" -> inbox.add(recipient,"claim",id,key,"todo","报账待审批","请在"+step+"环节审批");
            case "progress" -> inbox.add(recipient,"claim",id,key,"progress","报账审批进度",step+"已通过");
            case "rejected" -> inbox.add(recipient,"claim",id,key,"todo","报账已退回","请查看审批意见并修改重提");
            case "archived" -> inbox.add(recipient,"claim",id,key,"progress","报账已归档","全部审批已完成");
        }
    }

    void claimReassigned(long recipient,long id,int stage,long eventId) {
        inbox.add(recipient,"claim",id,"pending-"+stage+"-"+eventId,"todo","报账待审批",
            "请在"+ApprovalRound.steps().get(stage-1)+"环节审批");
    }

    void payment(long batchId,Long itemId,String action) {
        payments.enqueue(batchId,itemId,action);
    }

    private boolean claimVisible(Account actor,long id,String key,boolean todo) {
        if(!AnnouncementRules.eligible(actor)) return false;
        if(key.startsWith(WxPaymentMessages.WORK)) return payments.visible(actor,id,key,todo);
        var params=ClaimAccess.args(actor);
        params.put("id",id); params.put("key",key);
        String match;
        if(todo && key.startsWith("finance-")) {
            if(!actor.has("finance") || !latest(actor,"claim",id,key)) return false;
            match=ClaimAccess.FOLLOWUP;
        } else if(todo && key.startsWith("pending-")) {
            // Approval routes assign distinct people and exclude the submitter.
            if(!latest(actor,"claim",id,key)) return false;
            match="c.state='in_review' AND a.user_id=:uid AND NOT a.signed AND CONCAT('pending-',a.stage)=SUBSTRING_INDEX(:key,'-',2)";
        } else {
            if(!actor.has("teacher")) return false;
            match="c.submitter_id=:uid";
            if(todo) match+=" AND c.state='rejected' AND newer.revision_id IS NULL AND CONCAT('rejected-',c.current_stage)=:key";
        }
        return !jdbc.queryForList(ClaimAccess.VISIBLE_IDS+" AND c.id=:id AND "+match,params,Long.class).isEmpty();
    }

    void leave(LeaveService.Request item,Account actor,String action) {
        if("approve".equals(action) && item.flow().state().equals("pending")) {
            store.accounts(item.reviewer()).stream().filter(Account::enabled).filter(item::allowed).forEach(a->
                inbox.add(a.id(),"leave",item.id(),"leave-"+item.version(),"todo","请假待办","请审批请假申请"));
            inbox.add(item.owner(),"leave",item.id(),"leave-"+item.version(),"progress","请假进度","上一级已同意，等待下一岗位审批");
            return;
        }
        long recipient=actor.id()==item.owner()?item.reviewer():item.owner();
        if(recipient==actor.id()) return;
        String summary=switch(action) {
            case "create","resubmit" -> "请审批请假申请";
            case "withdraw" -> "申请人已撤回请假";
            case "return" -> "请假已退回，请修改重提";
            case "approve" -> "请假已批准，请在返岗后销假";
            case "report" -> "请确认销假申请";
            case "sendBack" -> "销假已退回，请重新填报";
            case "confirm" -> "销假已确认";
            default -> throw new IllegalArgumentException(action);
        };
        store.accounts(recipient).stream().filter(Account::enabled).filter(item::allowed).forEach(a->{
            boolean todo=!"approve".equals(action) && item.flow().todo(item.mine(a),LeaveFlow.now());
            inbox.add(recipient,"leave",item.id(),"leave-"+item.version(),todo?"todo":"progress",
                todo?"请假待办":"请假进度",summary);
        });
    }

    static boolean leaveVisible(LeaveService.Request item,Account actor,String key,boolean todo) {
        return item.allowed(actor) && (!todo || (currentKey(key,"leave-"+item.version(),!item.mine(actor)) &&
            item.flow().todo(item.mine(actor),LeaveFlow.now())));
    }

    private List<Long> administrators() {
        return store.db.queryForList("""
            SELECT DISTINCT u.id FROM campus_user u JOIN campus_role_grant g
              ON g.school_id=u.school_id AND g.user_id=u.id AND g.unit_id=u.home_unit_id
            WHERE u.school_id=1 AND u.enabled=1 AND g.role_code IN ('administrator','super_admin')
            ORDER BY u.id
            """,Long.class);
    }

    void booking(Account actor,long id,int version,String action) {
        String key="booking-"+version;
        if(action.equals("create") || action.equals("resubmit")) {
            if(VenueRules.admin(actor)) return; // A meeting booked the venue directly.
            inbox.addAll(administrators(),"booking",id,key,"todo","场馆预约待审批","请核对时段并处理预约");
            return;
        }
        long owner=store.db.queryForObject("SELECT owner_id FROM campus_booking WHERE school_id=1 AND id=?",Long.class,id);
        if(owner==actor.id() || store.accounts(owner).stream().noneMatch(a->VenueRules.admin(a) || AnnouncementRules.eligible(a)))
            return;
        String summary=switch(action) {
            case "approve" -> "预约已批准";
            case "return" -> "预约已退回，请修改重提";
            case "link" -> "预约已关联会议";
            case "cancel" -> "预约已取消，时段已释放";
            default -> throw new IllegalArgumentException(action);
        };
        inbox.add(owner,"booking",id,key,action.equals("return")?"todo":"progress","场馆预约",summary);
    }

    void repair(Job job,Account actor,String action) {
        if(action.equals("convert")) return; // Only the owner can use the resulting draft.
        var recipients=new TreeSet<Long>();
        recipients.add(job.owner());
        if(job.flow().assigned()) recipients.add(job.provider());
        if(job.flow().todo(Role.DISPATCH)) recipients.addAll(administrators());
        if(job.flow().todo(Role.HEAD) && job.reviewer()>0) recipients.add(job.reviewer());
        recipients.remove(actor.id());
        for(long id:recipients) store.accounts(id).stream().filter(Account::enabled)
            .forEach(a->repairMessage(job,a,action));
    }

    private static String repairKey(Job job,Role role) {
        // A worker reassigned back to this job cannot open reminders from an earlier assignment.
        return role.name()+"-"+(role==Role.WORKER?job.since():0)+"-";
    }

    private void repairMessage(Job job,Account actor,String action) {
        Role role=job.role(actor);
        if(role==null) return;
        boolean todo=job.flow().todo(role);
        if(!todo && role!=Role.OWNER && role!=Role.WORKER) return;
        String summary=switch(job.flow().state()) {
            case "new" -> role==Role.DISPATCH?"有工单待派工":"工单等待重新派工";
            case "assigned" -> role==Role.WORKER?"请确认接单":"维修人员已指派";
            case "checking" -> "维修人员已接单";
            case "pricing" -> role==Role.HEAD?"请审核维修报价":"维修报价待审核";
            case "returned" -> "维修报价已退回";
            case "working" -> switch(action) {
                case "rework" -> "申请人要求返工";
                case "approve" -> "维修报价已批准";
                default -> "工单进入维修阶段";
            };
            case "paused" -> "工单已暂停";
            case "rejected" -> action.equals("reject")?"工单已驳回":"工单已终止";
            case "accepting" -> "维修已完工，请验收";
            case "closed" -> "维修已验收";
            default -> throw new IllegalArgumentException(action);
        };
        if("progress".equals(action)) summary="维修人员已更新进度";
        if("decline".equals(action)) summary="维修人员已拒接，请核对派单";
        String key=repairKey(job,role)+job.version();
        inbox.add(actor.id(),"repair",job.id(),key,
            todo?"todo":"progress",todo?"报修待办":"报修进度",summary);
        if(todo && role==Role.WORKER && actor.has("vendor")) official.enqueue(job.id(),key);
    }

    void repairReminder(Job job,Long target,boolean automatic) {
        String suffix=job.version()+(automatic?"-remind-auto":"-remind-manual");
        if(target!=null) {
            var account=store.user(target);
            Role role=job.role(account);
            if(role!=null && account.enabled() && job.flow().todo(role)) {
                String key=repairKey(job,role)+suffix;
                inbox.add(target,"repair",job.id(),key,"todo",automatic?"维修超时提醒":"维修催办",switch(role) {
                    case OWNER -> "请核对维修结果并验收";
                    case HEAD -> "请及时处理维修报价";
                    default -> job.flow().state().equals("assigned")?"请及时确认接单":"请跟进当前维修工单";
                });
                if(role==Role.WORKER && account.has("vendor")) official.enqueue(job.id(),key);
            }
        }
        if(automatic) inbox.addAll(administrators(),"repair",job.id(),repairKey(job,Role.DISPATCH)+suffix,
            "todo","维修超时跟进",target==null?"请核实维修派单与当前人员":"请跟进超时维修工单");
    }

    void repairDeliveryIssue(Job job,long delivery) {
        inbox.addAll(administrators(),"repair",job.id(),repairKey(job,Role.DISPATCH)+job.version()+"-delivery-"+delivery,
            "todo","服务号投递异常","请核实接单情况或重新派单");
    }

    static boolean repairVisible(Job job,Account actor,String key,boolean todo) {
        var role=job.role(actor);
        if(role==null || !key.startsWith(repairKey(job,role))) return false;
        if(todo && role==Role.DISPATCH && key.matches(repairKey(job,role)+job.version()+"-delivery-[1-9][0-9]*"))
            return job.flow().todo(Role.WORKER) || job.flow().todo(Role.DISPATCH);
        String prefix=repairKey(job,role)+job.version()+"-remind-";
        if(todo && key.startsWith(prefix)) {
            if(role==Role.DISPATCH) return key.equals(prefix+"auto");
            return job.flow().todo(role) && (key.equals(prefix+"auto") || key.equals(prefix+"manual"));
        }
        return !todo || (job.flow().todo(role) && currentKey(key,repairKey(job,role)+job.version(),role==Role.HEAD));
    }

    private static boolean currentKey(String key,String expected,boolean delegated) {
        return key.equals(expected) || (delegated && key.matches(expected+"-flow-[1-9][0-9]*"));
    }

    void reassigned(String module,long id,long recipient,long eventId) {
        var actor=store.user(recipient);
        if(!actor.enabled()) return;
        String suffix="-flow-"+eventId;
        switch(module) {
            case "leave" -> LeaveService.find(store.db,id,false).ifPresent(item->{
                String key="leave-"+item.version()+suffix;
                if(leaveVisible(item,actor,key,true))
                    inbox.add(recipient,module,id,key,"todo","请假待办",
                        item.flow().state().equals("closing")?"请确认销假申请":"请审批请假申请");
            });
            case "repair" -> RepairOrders.find(store.db,providers,id,false).ifPresent(job->{
                String key=repairKey(job,Role.HEAD)+job.version()+suffix;
                if(repairVisible(job,actor,key,true))
                    inbox.add(recipient,module,id,key,"todo","报修待办","请审核维修报价");
            });
            default -> throw new IllegalArgumentException(module);
        }
    }

    // Returning to the same reviewer after delegation must not revive an older queued reminder.
    private boolean latest(Account actor,String module,long id,String key) {
        return store.db.queryForList("""
            SELECT event_key FROM campus_wx_message
            WHERE school_id=1 AND recipient_id=? AND module=? AND object_id=? AND kind='todo'
              AND event_key NOT LIKE 'pay-work-%'
            ORDER BY id DESC LIMIT 1
            """,String.class,actor.id(),module,id).contains(key);
    }

    void announcement(long id,List<Person> targets) {
        inbox.addAll(targets.stream().map(Person::id).toList(),"announcement",id,"receipt-0","todo",
            "行政通知待回执","请阅读通知并提交回执");
    }
    void remind(long id,Map<Long,Integer> counts) {
        // Only the latest reminder for each outstanding receipt remains actionable.
        var batches=new TreeMap<Integer,List<Long>>();
        counts.forEach((user,count)->batches.computeIfAbsent(count,k->new ArrayList<>()).add(user));
        batches.forEach((count,users)->inbox.addAll(users,"announcement",id,"receipt-"+count,"todo",
            "行政通知催办","请尽快提交通知回执"));
    }
    void meeting(long id,List<Person> people) {
        inbox.addAll(people.stream().map(Person::id).toList(),"meeting",id,"invite","todo",
            "会议通知","请查看会议安排并按时签到");
    }
    void relocate(long id) {
        var attendees=new HashSet<>(store.db.queryForList("""
            SELECT user_id FROM campus_meeting_attendee WHERE school_id=1 AND meeting_id=?
            """,Long.class,id));
        var users=store.accounts(null).stream().filter(AnnouncementRules::eligible)
            .map(Account::id).filter(attendees::contains).toList();
        inbox.addAll(users,"meeting",id,"relocate","progress","会议地点变更","请查看最新参会地点");
    }

    /** Recheck the source document for both queued delivery and opening from the inbox. */
    boolean visible(Account actor,String module,long id,String key,String kind) {
        if(!actor.enabled() || !("todo".equals(kind) || "progress".equals(kind))) return false;
        boolean todo="todo".equals(kind);
        return switch(module) {
            case "claim" -> claimVisible(actor,id,key,todo);
            case "food" -> FoodService.messageVisible(store,actor,id,key,todo);
            case "meal" -> MealService.messageVisible(store,actor,id,key,todo);
            case "followup" -> MeetingTasks.messageVisible(store,actor,id,key,todo);
            case "travel" -> TravelBook.messageVisible(store,actor,id,key,todo);
            case "purchase" -> PurchaseBook.messageVisible(store,actor,id,key,todo);
            case "leave" -> LeaveService.find(store.db,id,false)
                .filter(item->leaveVisible(item,actor,key,todo))
                .filter(item->!todo || item.mine(actor) || latest(actor,module,id,key)).isPresent();
            case "booking" -> BookingService.find(store.db,actor,id)
                .filter(b->todo ? b.todo() && key.equals("booking-"+b.version()) : b.mine()).isPresent();
            case "repair" -> RepairOrders.find(store.db,providers,id,false)
                .filter(job->repairVisible(job,actor,key,todo))
                .filter(job->!key.contains("-delivery-") || store.count("""
                    SELECT EXISTS(SELECT 1 FROM campus_official_delivery d WHERE d.school_id=1 AND d.repair_id=?
                      AND d.assignment=? AND d.id=(SELECT MAX(n.id) FROM campus_official_delivery n
                        WHERE n.school_id=d.school_id AND n.repair_id=d.repair_id AND n.assignment=d.assignment)
                      AND CONCAT('DISPATCH-0-',d.repair_version,'-delivery-',d.id)=?)
                    """,id,job.since(),key)>0)
                .filter(job->!todo || job.role(actor)!=Role.HEAD || latest(actor,module,id,key)).isPresent();
            case "announcement" -> todo && AnnouncementRules.eligible(actor) && store.count("""
                SELECT COUNT(*) FROM campus_announcement_receipt WHERE school_id=1 AND announcement_id=?
                  AND recipient_id=? AND ack_at IS NULL AND CONCAT('receipt-',remind_count)=?
                """,id,actor.id(),key)>0;
            case "meeting" -> AnnouncementRules.eligible(actor) && store.count("""
                SELECT COUNT(*) FROM campus_meeting_attendee a JOIN campus_meeting m
                  ON m.school_id=a.school_id AND m.id=a.meeting_id
                WHERE a.school_id=1 AND a.meeting_id=? AND a.user_id=?
                  AND (? OR (a.signed_at IS NULL AND m.closes_at>?))
                """,id,actor.id(),!todo,MeetingWindow.now())>0;
            default -> false;
        };
    }
}
