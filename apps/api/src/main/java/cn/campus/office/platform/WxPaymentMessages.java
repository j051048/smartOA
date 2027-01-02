package cn.campus.office.platform;

import java.util.*;
import java.util.regex.Pattern;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.PaymentBook.*;

/** Staff follow batch permissions, never the visibility of the associated reimbursement. */
@Service @Profile("local")
class WxPaymentMessages {
    static final String WORK="pay-work-";
    private static final Pattern WORK_KEY=Pattern.compile(WORK+"([1-9][0-9]*)-(0|[1-9][0-9]*)-[0-9]+");
    private final OfficeStore store;
    private final WxInbox inbox;
    private final PaymentBook book;

    WxPaymentMessages(OfficeStore store,WxInbox inbox,PaymentBook book) {
        this.store=store; this.inbox=inbox; this.book=book;
    }

    record Notice(long revision,String key,String kind,String title,String summary) {}

    private void send(long recipient,Notice n) {
        inbox.add(recipient,"claim",n.revision,n.key,n.kind,n.title,n.summary);
    }

    void enqueue(long batchId,Long itemId,String action) {
        var cashier=store.user(store.db.queryForObject(
            "SELECT cashier_id FROM campus_pay_batch WHERE school_id=1 AND id=?",Long.class,batchId));
        var group=book.group(cashier,batchId);
        if(itemId!=null) {
            var line=group.line(itemId);
            var result=result(line.item(),action);
            if(result!=null) store.accounts(line.applicant()).stream()
                .filter(AnnouncementRules::eligible).filter(a->a.has("teacher")).forEach(a->send(a.id(),result));
        }
        long recipient=switch(action) {
            case "batch","reverse" -> group.reviewer();
            case "ready","approve","register" -> cashier.id();
            case "reject","receipt" -> group.maker();
            // A declined reversal can re-open the receipt or posting step with a new version.
            case "deny_reverse" -> group.line(itemId).item().canUpload()?cashier.id():group.maker();
            default -> 0;
        };
        if(recipient==0) return;
        var actor=recipient==cashier.id()?cashier:store.user(recipient);
        var view=recipient==cashier.id()?group:book.group(actor,batchId);
        var next=work(actor,view,itemId);
        if(next!=null) send(recipient,next);
    }

    static Notice result(Item item,String action) {
        String key="pay-result-"+item.id()+"-"+item.version();
        return switch(action) {
            case "register" -> item.state().equals("paid")?
                new Notice(item.revisionId(),key,"progress","报账已付款","出纳已登记付款，请核对到账情况"):null;
            case "post" -> item.state().equals("posted")?
                new Notice(item.revisionId(),key,"progress","报账已入账","会计已入账，可查看付款进度"):null;
            case "fail" -> item.state().equals("failed")?
                new Notice(item.revisionId(),key,"progress","报账付款未成功","审批有效，财务将核对。无需重复报账"):null;
            case "reversed" -> item.state().equals("reversed")?
                new Notice(item.revisionId(),key,"progress","报账付款已冲正","已恢复待付款，请关注付款进度"):null;
            default -> null;
        };
    }

    // A single batch reminder stays live until the last ready line has been processed.
    // Item reminders expire on every transition, even if an old step later reopens.
    static Notice work(Account actor,Group group,Long itemId) {
        if(!AnnouncementRules.eligible(actor) || !group.visible(actor) || group.lines().isEmpty()) return null;
        var b=group.batch();
        String prefix=WORK+b.id()+"-";
        if(itemId==null) {
            long id=b.items().getFirst().revisionId();
            String key=prefix+"0-"+b.version();
            if(b.canApprove() && group.reviewer()==actor.id())
                return new Notice(id,key,"todo","付款批次待审批","请登录学校网页端审批付款批次");
            if(b.cashierId()==actor.id() && b.items().stream().anyMatch(Item::canPay))
                return new Notice(id,key,"todo","报账待付款","请登录学校网页端核对付款批次");
            if(b.state().equals("rejected") && group.maker()==actor.id() && actor.has("finance"))
                return new Notice(id,key,"progress","付款批次已退回","请登录学校网页端查看退回意见");
            return null;
        }
        for(var item:b.items()) if(item.id()==itemId) {
            String key=prefix+item.id()+"-"+item.version();
            long id=item.revisionId();
            if(item.canUpload() && b.cashierId()==actor.id())
                return new Notice(id,key,"todo","付款待补回单","请登录学校网页端上传银行回单");
            if(item.canPost() && group.maker()==actor.id())
                return new Notice(id,key,"todo","报账待入账","请登录学校网页端核对回单并入账");
            if(item.canReview() && group.reviewer()==actor.id())
                return new Notice(id,key,"todo","付款冲正待审批","请登录学校网页端审批付款冲正");
        }
        return null;
    }

    static Long batchId(String key) {
        var match=WORK_KEY.matcher(key);
        try { return match.matches()?Long.valueOf(match.group(1)):null; }
        catch(NumberFormatException ignored) { return null; }
    }

    boolean visible(Account actor,long revision,String key,boolean todo) {
        var match=WORK_KEY.matcher(key);
        if(!match.matches() || !SchoolModules.current(store).budgets()) return false;
        try {
            long batch=Long.parseLong(match.group(1)),item=Long.parseLong(match.group(2));
            var n=work(actor,book.group(actor,batch),item==0?null:item);
            return n!=null && n.revision==revision && n.key.equals(key) && n.kind.equals(todo?"todo":"progress");
        } catch(NumberFormatException ignored) { return false; }
        catch(OfficeError error) {
            if(error.status==404) return false;
            throw error;
        }
    }
}
