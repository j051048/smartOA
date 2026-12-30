package cn.campus.office.platform;

import java.util.*;
import java.util.stream.Collectors;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;
import org.springframework.jdbc.core.JdbcTemplate;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.PurchaseBook.Entry;
import static cn.campus.office.platform.OfficeError.*;
import static cn.campus.office.reimbursement.MaterialPolicy.MAX_CENTS;

/** Append-only quantities. Stock and invoice settlement share the purchase lock, not a cash balance. */
@Service @Profile("local")
class PurchaseStock {
    private final PurchaseBook book;
    private final OfficeStore store;
    private final JdbcTemplate db;
    PurchaseStock(PurchaseBook book) { this.book=book; store=book.store; db=book.db; }

    record Stock(long id,long purchaseId,int purchaseVersion,String purchaseNo,long batchId,String batchNo,
                 String unitName,String hall,String supplier,String name,String spec,String unit,long quantityMilli,
                 long amountCents,long balanceMilli,long issuedMilli,long adjustmentMilli,boolean canManage,String createdAt) {}
    record Movement(long id,long stockId,String action,long beforeMilli,long afterMilli,long deltaMilli,
                    String recipient,String actor,String note,String createdAt) {}
    record Person(long id,String name,String unitName) {}
    record Board(List<Stock> stocks,List<Movement> movements,List<Person> recipients) {}

    static boolean manages(Entry order) {
        return order.receiver() && Set.of("active","closed").contains(order.row().state());
    }
    Board list(Account actor) {
        if(!PurchaseBook.member(actor)) throw forbidden();
        var orders=book.entries(actor);
        var ledger=ledger(orders);
        var users=orders.stream().anyMatch(PurchaseStock::manages)?store.accounts(null).stream()
            .filter(AnnouncementRules::eligible).map(u->new Person(u.id(),u.name(),u.unitName())).toList():List.<Person>of();
        return new Board(ledger.stocks,ledger.movements,users);
    }
    Board ledger(List<Entry> orders) {
        if(orders.isEmpty()) return new Board(List.of(),List.of(),List.of());
        var visible=orders.stream().collect(Collectors.toMap(e->e.row().id(),e->e));
        String ids=visible.keySet().toString();
        String scope="""
             FROM campus_stock_item s JOIN JSON_TABLE(?, '$[*]' COLUMNS(pid BIGINT PATH '$')) a ON a.pid=s.purchase_id
             JOIN campus_purchase_batch b ON b.school_id=s.school_id AND b.purchase_id=s.purchase_id AND b.id=s.batch_id
             JOIN campus_stock_move m ON m.school_id=s.school_id AND m.stock_id=s.id WHERE s.school_id=1
            """;
        var stocks=db.query("""
            SELECT s.*,b.batch_no,SUM(IF(m.action_code='issue',CAST(m.before_milli AS SIGNED)-m.after_milli,0)) issued,
              SUM(IF(m.action_code='count',CAST(m.after_milli AS SIGNED)-CAST(m.before_milli AS SIGNED),0)) adjustment
            """+scope+" GROUP BY s.id,b.batch_no ORDER BY s.id DESC",(r,n)->{
                var order=visible.get(r.getLong("purchase_id"));
                var row=order.row();
                long initial=r.getLong("quantity_milli"),issued=r.getLong("issued"),adjustment=r.getLong("adjustment");
                return new Stock(r.getLong("id"),row.id(),row.version(),row.no(),r.getLong("batch_id"),r.getString("batch_no"),
                    row.unit(),row.hall(),row.supplier(),r.getString("item_name"),r.getString("specification"),r.getString("unit"),
                    initial,r.getLong("amount_cents"),initial-issued+adjustment,issued,adjustment,manages(order),
                    r.getTimestamp("created_at").toInstant().toString());
            },ids);
        var moves=db.query("SELECT m.* "+scope+" ORDER BY m.id DESC",(r,n)->{
            long before=r.getLong("before_milli"),after=r.getLong("after_milli");
            return new Movement(r.getLong("id"),r.getLong("stock_id"),r.getString("action_code"),before,after,after-before,
                r.getString("recipient_name"),r.getString("actor_name"),r.getString("note"),r.getTimestamp("created_at").toInstant().toString());
        },ids);
        return new Board(stocks,moves,List.of());
    }
    static long quantity(Fields f,boolean zero) {
        Object x=f.data().get("quantityMilli");
        if(x instanceof Integer || x instanceof Long) {
            long n=((Number)x).longValue();
            if(n>=(zero?0:1) && n<=1_000_000_000L) return n;
        }
        throw invalid("数量最多 100 万，保留三位小数，仅盘点允许为零");
    }
    record Line(String name,String spec,String unit,long quantity,long amount) {
        @SuppressWarnings("unchecked")
        static List<Line> parse(Fields input,long amount) {
            var result=new ArrayList<Line>();
            var keys=new HashSet<List<String>>();
            for(Object raw:input.list("stockLines",30)) {
                if(!(raw instanceof Map<?,?> map)) throw invalid("请逐项填写入库物资");
                var f=new Fields((Map<String,Object>)map).only("name","spec","unit","quantityMilli","amountCents");
                var item=new Line(f.text("name",80),f.text("spec",80,false),f.text("unit",16),
                    PurchaseStock.quantity(f,false),Budgets.number(f,"amountCents",1,MAX_CENTS));
                if(!keys.add(List.of(item.name,item.spec,item.unit))) throw invalid("同一批次内相同物资、规格和单位请合并录入");
                result.add(item);
            }
            if(result.stream().mapToLong(Line::amount).sum()!=amount) throw conflict("入库明细总金额须与验收批次金额相同");
            return result;
        }
    }
    String act(Account actor,Entry order,Fields f,String action,String note) {
        if(!manages(order)) throw forbidden();
        long purchase=order.row().id();
        int version=order.row().version()+1;
        if(action.equals("stockIn")) {
            f.only("action","version","note","batchId","stockLines");
            long batch=f.id("batchId");
            long amount=store.count("""
                SELECT COALESCE(SUM(b.amount_cents),0) FROM campus_purchase_batch b WHERE b.school_id=1
                  AND b.id=? AND b.purchase_id=? AND b.status='accepted'
                  AND NOT EXISTS(SELECT 1 FROM campus_stock_item s WHERE s.school_id=b.school_id AND s.batch_id=b.id)
                """,batch,purchase);
            if(amount==0) throw conflict("请选择尚未入库的已验收批次");
            int pos=0;
            for(var item:Line.parse(f,amount)) {
                db.update("""
                    INSERT INTO campus_stock_item(school_id,purchase_id,batch_id,position_no,item_name,specification,
                      unit,quantity_milli,amount_cents) VALUES(1,?,?,?,?,?,?,?,?)
                    """,purchase,batch,++pos,item.name,item.spec,item.unit,item.quantity,item.amount);
                log(store.insertedId(),version,action,0,item.quantity,actor,null,note);
            }
            return "物资入库 · "+pos+" 项";
        }
        boolean issue=action.equals("issue");
        if(issue) f.only("action","version","note","stockId","quantityMilli","recipientId");
        else f.only("action","version","note","stockId","quantityMilli");
        long stock=f.id("stockId"),n=quantity(f,!issue);
        long balance=db.queryForList("""
            SELECT m.after_milli FROM campus_stock_item s JOIN campus_stock_move m ON m.school_id=s.school_id AND m.stock_id=s.id
            WHERE s.school_id=1 AND s.purchase_id=? AND s.id=? ORDER BY m.version_no DESC LIMIT 1
            """,Long.class,purchase,stock).stream().findFirst().orElseThrow(OfficeError::forbidden);
        if(issue && balance<n) throw conflict("领用数量超过当前库存，请刷新核对");
        var recipient=issue?store.accounts(f.id("recipientId")).stream().filter(AnnouncementRules::eligible)
            .findFirst().orElseThrow(()->invalid("请指定在职校内领用人")):null;
        log(stock,version,action,balance,issue?balance-n:n,actor,recipient,note);
        return issue?"领用出库":n==balance?"库存盘点 · 账实相符":n>balance?"库存盘点 · 盘盈":"库存盘点 · 盘亏";
    }
    private void log(long stock,int version,String action,long before,long after,Account actor,Account recipient,String note) {
        db.update("""
            INSERT INTO campus_stock_move(school_id,stock_id,version_no,action_code,before_milli,after_milli,
              actor_id,actor_name,recipient_id,recipient_name,note) VALUES(1,?,?,?,?,?,?,?,?,?,?)
            """,stock,version,action,before,after,actor.id(),actor.name(),recipient==null?null:recipient.id(),
            recipient==null?"":recipient.name(),note);
    }
}
