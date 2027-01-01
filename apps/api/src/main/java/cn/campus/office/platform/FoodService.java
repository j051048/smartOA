package cn.campus.office.platform;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class FoodService {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final WxInbox inbox;
    private final ObjectMapper mapper;
    private final TransactionTemplate tx;
    private final int testSeconds;
    FoodService(OfficeStore store,WxInbox inbox,ObjectMapper mapper,TransactionTemplate tx,Environment env) {
        this.store=store; db=store.db; this.inbox=inbox; this.mapper=mapper; this.tx=tx;
        testSeconds=env.getProperty("spring.datasource.url","").startsWith("jdbc:mysql://127.0.0.1:13316/campus_office?")
            ?env.getProperty("campus.repair.test-seconds",Integer.class,0):0;
    }

    record Person(long id,String name) {}
    record Stats(int inspections,int issues,int closed,int overdue,int pending) {}
    record Hall(long id,String name,List<String> roles,List<Person> workers,Stats stats,String bulletin,String publishedAt,int publicationVersion) {}
    record Board(String today,List<Hall> halls,List<Row> rows) {}
    record Row(long id,String no,String title,int version,long hallId,String hall,String category,String kind,String state,
               boolean mine,boolean todo,boolean overdue,List<String> actions,String createdAt,String updatedAt,
               String dueAt,int reminders,String worker) {}
    record Event(String action,String actor,String note,String createdAt,List<RepairOrders.Proof> files) {}
    record Detail(@JsonUnwrapped Row row,String description,String reply,List<Event> events) {}
    private record Item(long id,String no,String kind,long hallId,String hall,String category,int version,FoodFlow flow,
                        int hours,String worker,String created,String updated,int reminders) {
        Row row(long user,String duty,Instant now) {
            String suffix="inspection".equals(kind)?"自查":"反馈";
            return new Row(id,no,category.endsWith(suffix)?category:category+suffix,version,hallId,hall,category,kind,
                flow.state(),flow.owner()==user,flow.responsible(user,duty),flow.overdue(now),flow.actions(user,duty,now),
                created,updated,flow.due()==null?"":flow.due().toString(),reminders,flow.full(user,duty)?worker:"");
        }
    }

    private static final String BASE="""
        SELECT c.id,c.case_no,c.kind,c.hall_id,h.name hall,c.category,c.version_no,c.state,c.owner_id,c.inspector_id,
          c.worker_id,c.current_worker,c.contributors,c.hours_limit,c.due_at,c.created_at,c.updated_at,COALESCE(u.display_name,'') worker,
          (SELECT COUNT(*) FROM campus_food_event e WHERE e.school_id=c.school_id AND e.case_id=c.id
            AND e.action_code IN ('remind','auto')) reminders,
          EXISTS(SELECT 1 FROM campus_food_event e WHERE e.school_id=c.school_id AND e.case_id=c.id
            AND e.version_no=c.version_no AND e.action_code='remind') reminded
        FROM campus_food_routed c JOIN campus_food_hall h ON h.school_id=c.school_id AND h.id=c.hall_id
        LEFT JOIN campus_user u ON u.school_id=c.school_id AND u.id=c.current_worker
        WHERE c.school_id=1
        """;
    private static FoodFlow flow(ResultSet r) throws SQLException {
        var due=r.getTimestamp("due_at");
        var contributors=new HashSet<Long>();
        // The view aggregates numeric actor IDs only. Include prior rounds after a proxy or handover ends.
        var list=r.getString("contributors");
        if(list!=null && list.length()>2)
            for(String value:list.substring(1,list.length()-1).split(",")) contributors.add(Long.parseLong(value.trim()));
        return new FoodFlow(r.getLong("owner_id"),r.getLong("inspector_id"),r.getLong("current_worker"),
            r.getString("state"),due==null?null:due.toInstant(),r.getBoolean("reminded"),r.getLong("worker_id"),contributors);
    }
    private static Item read(ResultSet r,int n) throws SQLException {
        return new Item(r.getLong("id"),r.getString("case_no"),r.getString("kind"),r.getLong("hall_id"),
            r.getString("hall"),r.getString("category"),r.getInt("version_no"),flow(r),r.getInt("hours_limit"),
            r.getString("worker"),r.getTimestamp("created_at").toInstant().toString(),
            r.getTimestamp("updated_at").toInstant().toString(),r.getInt("reminders"));
    }
    private Item get(long id,boolean lock) {
        if(lock) db.queryForList("SELECT id FROM campus_food_case WHERE school_id=1 AND id=? FOR UPDATE",Long.class,id);
        return db.query(BASE+" AND c.id=?",FoodService::read,id).stream().findFirst().orElseThrow(OfficeError::missing);
    }
    private static void require(Account actor) { if(!FoodFlow.member(actor)) throw forbidden(); }
    private Map<Long,String> duties(Account actor) {
        require(actor);
        var map=new HashMap<Long,String>();
        db.query("SELECT hall_id,duty FROM campus_food_effective WHERE school_id=1 AND user_id=?",
            r->{map.put(r.getLong(1),r.getString(2));},actor.id());
        return map;
    }
    private record Assignment(long id,String name,String duty) {}
    private List<Assignment> roster(long hall) {
        return db.query("""
            SELECT d.user_id,u.display_name,d.duty FROM campus_food_effective d
            JOIN campus_user u ON u.school_id=d.school_id AND u.id=d.user_id
            WHERE d.school_id=1 AND d.hall_id=? ORDER BY d.owner_id
            """,(r,n)->new Assignment(r.getLong(1),r.getString(2),r.getString(3)),hall);
    }
    private List<Person> workers(long hall) {
        return roster(hall).stream().filter(p->p.duty.equals("fix")).map(p->new Person(p.id,p.name)).toList();
    }
    private List<Row> rows(long uid,Map<Long,String> duties,boolean desk,Instant now) {
        return db.query(BASE+"""
            AND (c.owner_id=? OR EXISTS(SELECT 1 FROM campus_food_effective d
              WHERE d.school_id=c.school_id AND d.hall_id=c.hall_id AND d.user_id=?))
            ORDER BY c.updated_at DESC,c.id DESC
            """,FoodService::read,uid,uid).stream()
            .filter(i->i.flow.visible(uid,duties.getOrDefault(i.hallId,"")))
            .map(i->i.row(uid,duties.getOrDefault(i.hallId,""),now))
            .filter(r->!desk || r.mine || r.todo).toList();
    }
    List<Row> desk(Account actor) {
        return FoodFlow.member(actor)?rows(actor.id(),duties(actor),true,Instant.now()):List.of();
    }
    List<Row> history(Account actor) {
        return FoodFlow.member(actor)?rows(actor.id(),duties(actor),false,Instant.now()):List.of();
    }

    Board board(Account actor) {
        var roles=duties(actor);
        var now=Instant.now();
        var day=now.atZone(AnnouncementRules.ZONE).toLocalDate();
        var halls=db.query("""
            SELECT h.id,h.name,b.bulletin,b.created_at,b.version_no,
              SUM(c.kind='inspection') inspections,SUM(c.state<>'recorded') issues,
              SUM(c.state='done') closed,SUM(c.due_at<=?) overdue,COUNT(c.due_at) pending
            FROM campus_food_hall h
            LEFT JOIN campus_food_case c ON c.school_id=h.school_id AND c.hall_id=h.id
            LEFT JOIN campus_food_bulletin b ON b.school_id=h.school_id AND b.hall_id=h.id AND b.service_day=?
              AND b.version_no=(SELECT MAX(m.version_no) FROM campus_food_bulletin m WHERE m.school_id=h.school_id
                AND m.hall_id=h.id AND m.service_day=?)
            WHERE h.school_id=1 GROUP BY h.id,h.name,b.bulletin,b.created_at,b.version_no ORDER BY h.id
            """,(r,n)->{
                var hall=r.getLong(1);
                String duty=roles.getOrDefault(hall,"");
                var stamp=r.getTimestamp(4);
                return new Hall(hall,r.getString(2),duty.isEmpty()?List.of():List.of(duty),
                    duty.equals("inspect")?workers(hall):List.of(),
                    new Stats(r.getInt(6),r.getInt(7),r.getInt(8),r.getInt(9),r.getInt(10)),
                    Objects.toString(r.getString(3),""),stamp==null?"":stamp.toInstant().toString(),r.getInt(5));
            },Timestamp.from(now),day,day);
        return new Board(day.toString(),halls,rows(actor.id(),roles,false,now));
    }
    Board publish(Account actor,Map<String,Object> body) {
        var f=new Fields(body).only("hallId","version","bulletin");
        long hall=f.id("hallId");
        if(!"inspect".equals(duties(actor).get(hall))) throw forbidden();
        if(!(body.get("version") instanceof Integer version) || version<0) throw invalid("请核对公示版本");
        var message=f.text("bulletin",300);
        db.queryForObject("SELECT id FROM campus_food_hall WHERE school_id=1 AND id=? FOR UPDATE",Long.class,hall);
        var day=AnnouncementRules.today();
        if(version!=store.count("SELECT COALESCE(MAX(version_no),0) FROM campus_food_bulletin WHERE school_id=1 AND hall_id=? AND service_day=?",hall,day))
            throw conflict("今日公示已更新，请刷新后重试");
        db.update("INSERT INTO campus_food_bulletin(school_id,hall_id,service_day,version_no,bulletin,actor_id) VALUES(1,?,?,?,?,?)",
            hall,day,version+1,message,actor.id());
        store.audit(actor.id(),"food_publish",hall);
        return board(actor);
    }

    Detail detail(Account actor,long id) {
        var roles=duties(actor);
        var item=get(id,false);
        return detail(actor,item,roles.getOrDefault(item.hallId,""));
    }
    private Detail detail(Account actor,Item i,String duty) {
        long uid=actor.id();
        if(!i.flow.visible(uid,duty)) throw forbidden();
        var row=i.row(uid,duty,Instant.now());
        boolean full=i.flow.full(uid,duty);
        // The supervisor sees progress only. Feedback owners see their own originals and a separate public reply.
        if(!full && !row.mine) return new Detail(row,"","",List.of());
        var data=db.queryForMap("SELECT description,reply FROM campus_food_case WHERE school_id=1 AND id=?",i.id);
        var history=new LinkedHashMap<Long,Event>();
        db.query("""
            SELECT e.id,e.action_code,e.actor_name,e.note,e.created_at,u.id,u.file_name,u.file_size
            FROM campus_food_event e LEFT JOIN campus_food_file f ON f.school_id=e.school_id AND f.event_id=e.id
              LEFT JOIN campus_upload u ON u.school_id=f.school_id AND u.id=f.upload_id
            WHERE e.school_id=1 AND e.case_id=? AND (? OR e.action_code='create')
            ORDER BY e.id,u.id
            """,r->{
                long eventId=r.getLong(1);
                if(!history.containsKey(eventId)) history.put(eventId,new Event(r.getString(2),r.getString(3),
                    r.getString(4),r.getTimestamp(5).toInstant().toString(),new ArrayList<>()));
                if(r.getObject(6)!=null) history.get(eventId).files().add(new RepairOrders.Proof(r.getLong(6),r.getString(7),r.getInt(8)));
            },i.id,full);
        return new Detail(row,(String)data.get("description"),(String)data.get("reply"),List.copyOf(history.values()));
    }

    static boolean messageVisible(OfficeStore store,Account a,long id,String key,boolean todo) {
        if(!FoodFlow.member(a)) return false;
        return store.db.query("""
            SELECT c.owner_id,c.worker_id,c.inspector_id,c.state,c.due_at,c.version_no,0 reminded,COALESCE(d.duty,''),
              c.current_worker,c.contributors
            FROM campus_food_routed c LEFT JOIN campus_food_effective d ON d.school_id=c.school_id
                AND d.hall_id=c.hall_id AND d.user_id=?
            WHERE c.school_id=1 AND c.id=?
            """,(r,n)->{
                var f=flow(r);
                if(!todo) {
                    if(key.endsWith("-escalate"))
                        return key.equals("food-"+r.getInt("version_no")+"-escalate") && r.getString(8).equals("lead") && f.due()!=null;
                    return f.owner()==a.id();
                }
                return f.responsible(a.id(),r.getString(8)) && key.startsWith("food-"+r.getInt("version_no")+"-");
            },a.id(),id).stream().anyMatch(Boolean::booleanValue);
    }
    boolean mayDownload(Account actor,long upload) {
        if(!FoodFlow.member(actor)) return false;
        return db.query("""
            SELECT c.owner_id,c.worker_id,c.inspector_id,c.state,c.due_at,0 reminded,COALESCE(d.duty,''),e.action_code,
              c.current_worker,c.contributors
            FROM campus_food_file f JOIN campus_food_event e ON e.school_id=f.school_id AND e.id=f.event_id
            JOIN campus_food_routed c ON c.school_id=e.school_id AND c.id=e.case_id
            LEFT JOIN campus_food_effective d ON d.school_id=c.school_id AND d.hall_id=c.hall_id AND d.user_id=?
            WHERE f.school_id=1 AND f.upload_id=?
            """,(r,n)->{
                var item=flow(r);
                return item.full(actor.id(),r.getString(7)) || (actor.id()==item.owner() && r.getString(8).equals("create"));
            },actor.id(),upload).stream().anyMatch(Boolean::booleanValue);
    }
    private Timestamp due(int hours) {
        return Timestamp.from(Instant.now().plus(testSeconds>0?Duration.ofSeconds(testSeconds):Duration.ofHours(hours)));
    }
    private void event(long id,int version,Account actor,String action,String note,List<Long> photos) {
        db.update("""
            INSERT INTO campus_food_event(school_id,case_id,version_no,action_code,actor_id,actor_name,note)
            VALUES(1,?,?,?,?,?,?)
            """,id,version,action,actor==null?null:actor.id(),actor==null?"系统":actor.name(),note);
        long event=store.insertedId();
        for(long file:photos) {
            SitePhotos.lockRecord(store,actor.id(),file);
            db.update("INSERT INTO campus_food_file(school_id,event_id,upload_id) VALUES(1,?,?)",event,file);
        }
        if(actor!=null) store.audit(actor.id(),"food_"+action,id);
    }
    private void notify(Item item,String action) {
        String key="food-"+item.version+"-"+action;
        var flow=item.flow;
        String task=switch(flow.state()) {
            case "triage" -> "请核实就餐反馈并派单";
            case "rectify" -> "reject".equals(action)?"复核退回，请重新整改":"请整改并提交现场佐证";
            case "verify" -> "请独立复核整改结果";
            default -> "";
        };
        boolean remind=action.equals("auto") || action.equals("remind");
        if(!task.isEmpty()) {
            var staff=roster(item.hallId);
            var users=staff.stream().filter(u->flow.responsible(u.id,u.duty)).map(Assignment::id).toList();
            if(users.isEmpty() && !action.equals("create") && !action.equals("auto"))
                throw conflict("缺少本食堂的在岗处理人，请核对食安岗位");
            inbox.addAll(users,"food",item.id,key,"todo",remind?"食安超时催办":"校园食安待办",task);
            if(action.equals("auto")) {
                var leads=staff.stream().filter(u->u.duty.equals("lead")).map(Assignment::id).toList();
                inbox.addAll(leads,"food",item.id,"food-"+item.version+"-escalate","progress","食安超时提醒",
                    users.isEmpty()?"暂无在岗办理人，请跟进":"有事项超时，请跟进进度");
            }
        }
        if(!remind && !action.equals("create") && FoodFlow.member(store.user(flow.owner()))) {
            String progress=switch(action) {
                case "assign" -> "已核实并派发整改";
                case "fix" -> "已提交整改，等待复核";
                case "reject" -> "已退回重新整改";
                default -> "已通过复核，请查看结果";
            };
            inbox.add(flow.owner(),"food",item.id,key+"-owner","progress","食安事项进度",progress);
        }
    }
    // Persist the permanent position holder. Current actions, files and messages follow the live proxy.
    private long position(long hall,long user) {
        return db.queryForList("""
            SELECT owner_id FROM campus_food_effective WHERE school_id=1 AND hall_id=? AND user_id=? AND duty='fix'
            """,Long.class,hall,user).stream().findFirst().orElseThrow(OfficeError::forbidden);
    }
    void ensureCovered(long hall) {
        var staff=roster(hall);
        for(var item:db.query(BASE+" AND c.hall_id=? AND c.due_at IS NOT NULL",FoodService::read,hall)) {
            if(staff.stream().noneMatch(u->item.flow.responsible(u.id,u.duty)))
                throw conflict("变更后有食安事项缺少合格办理人，请先安排交接");
        }
    }
    void handoff(long hall,long user,String eventKey) {
        var duty=db.queryForList("SELECT duty FROM campus_food_effective WHERE school_id=1 AND hall_id=? AND user_id=?",
            String.class,hall,user).stream().findFirst().orElse("");
        if(!Set.of("inspect","fix","review").contains(duty)) return;
        for(var i:db.query(BASE+" AND c.hall_id=? AND c.due_at IS NOT NULL",FoodService::read,hall)) {
            if(i.flow.responsible(user,duty)) inbox.add(user,"food",i.id,"food-"+i.version+"-handoff-"+eventKey,
                "todo","食安岗位交接","请接续办理校园食安事项");
        }
    }
    Detail create(Account actor,Map<String,Object> body) {
        return create(actor,FoodFlow.Create.parse(body));
    }
    Detail fromMeal(Account actor,long shift,long hall,String note,List<Long> files) {
        // The reserved request namespace cannot be provided by the public feedback API.
        return create(actor,new FoodFlow.Create("meal:"+shift,hall,"feedback","陪餐异常",note,false,files));
    }
    private Detail create(Account actor,FoodFlow.Create form) {
        var roles=duties(actor);
        long uid=actor.id(), hall=form.hall();
        boolean inspection=form.kind().equals("inspection");
        var duty=roles.getOrDefault(hall,"");
        if(inspection && !duty.equals("inspect")) throw forbidden();
        if(store.count("SELECT COUNT(*) FROM campus_food_hall WHERE school_id=1 AND id=?",hall)==0) throw invalid("请选择有效食堂");
        byte[] hash=OfficeStore.digest(mapper.writeValueAsBytes(form));
        db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,uid);
        var prior=db.query("""
            SELECT id,request_hash FROM campus_food_case WHERE school_id=1 AND owner_id=? AND request_id=?
            """,(r,n)->{
                if(!Arrays.equals(hash,r.getBytes(2))) throw conflict("同一请求号不能重复用于不同食安事项");
                return r.getLong(1);
            },uid,form.requestId());
        if(!prior.isEmpty()) return detail(actor,get(prior.getFirst(),false),duty);
        Long worker=form.abnormal()?workers(hall).stream().map(w->position(hall,w.id)).findFirst()
            .orElseThrow(()->conflict("本食堂暂无在岗整改负责人")):null;
        var no="SA-"+UUID.randomUUID().toString().replace("-","").substring(0,12).toUpperCase(Locale.ROOT);
        db.update("""
            INSERT INTO campus_food_case(school_id,hall_id,case_no,owner_id,request_id,request_hash,kind,category,
              description,state,inspector_id,worker_id,due_at) VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?)
            """,hall,no,uid,form.requestId(),hash,form.kind(),form.category(),form.description(),form.initial(),
            inspection?uid:null,worker,form.initial().equals("recorded")?null:due(24));
        long id=store.insertedId();
        String origin=form.category().equals("陪餐异常")?"陪餐发现问题，已转核实":"提交就餐反馈";
        event(id,1,actor,"create",!inspection?origin:form.abnormal()?"自查发现问题，已自动派单":"自查未发现异常",form.files());
        var result=get(id,false);
        notify(result,"create");
        return detail(actor,result,duty);
    }

    Detail act(Account actor,long id,Map<String,Object> body) {
        var roles=duties(actor);
        var item=get(id,true);
        var duty=roles.getOrDefault(item.hallId,"");
        long uid=actor.id();
        var f=item.flow;
        if(!f.visible(uid,duty)) throw forbidden();
        var input=FoodFlow.Action.parse(body);
        if(input.version()!=item.version) throw conflict("事项已更新，请刷新后核对");
        String action=input.action();
        if(!f.actions(uid,duty,Instant.now()).contains(action)) {
            if(action.equals("remind") && (duty.equals("lead") || duty.equals("inspect")))
                throw conflict("当前环节未超时或已手动催办");
            throw forbidden();
        }
        if(action.equals("remind")) {
            event(id,item.version,actor,action,"已催办当前处理人",List.of());
            notify(item,action);
        } else {
            String state;
            int hours=item.hours;
            long worker=f.originalWorker(),inspector=f.inspector();
            switch(action) {
                case "assign" -> {
                    worker=position(item.hallId,input.worker()); inspector=uid; hours=input.hours(); state="rectify";
                }
                case "fix" -> state="verify";
                case "reject" -> state="rectify";
                case "pass" -> state="done";
                default -> throw invalid("不支持的操作");
            }
            db.update("""
                UPDATE campus_food_case SET state=?,inspector_id=?,worker_id=?,hours_limit=?,due_at=?,reply=?,
                  version_no=version_no+1,updated_at=UTC_TIMESTAMP(3)
                WHERE school_id=1 AND id=?
                """,state,inspector,worker,hours,state.equals("done")?null:due(state.equals("rectify")?hours:24),input.reply(),id);
            event(id,item.version+1,actor,action,input.note(),input.files());
            notify(get(id,false),action);
        }
        var result=get(id,false);
        // Rejecting a report returns it to the worker and immediately revokes access to the evidence.
        if(!result.flow.visible(uid,duty))
            return new Detail(result.row(uid,duty,Instant.now()),"","",List.of());
        return detail(actor,result,duty);
    }

    @Scheduled(initialDelay=3000,fixedDelayString="${campus.food.scan-ms:${campus.repair.scan-ms:60000}}")
    void overdue() {
        var ids=db.queryForList("""
            SELECT c.id FROM campus_food_case c WHERE c.school_id=1 AND c.due_at<=UTC_TIMESTAMP(3)
              AND NOT EXISTS(SELECT 1 FROM campus_food_event e WHERE e.school_id=c.school_id
                  AND e.case_id=c.id AND e.version_no=c.version_no AND e.action_code='auto')
            ORDER BY c.due_at,c.id LIMIT 50
            """,Long.class);
        for(long id:ids) tx.executeWithoutResult(status->{
            db.queryForObject("SELECT id FROM campus_school WHERE id=1 FOR SHARE",Long.class);
            var item=get(id,true);
            if(!item.flow.overdue(Instant.now()) || store.count("""
                SELECT COUNT(*) FROM campus_food_event WHERE school_id=1 AND case_id=? AND version_no=? AND action_code='auto'
                """,id,item.version)>0) return;
            event(id,item.version,null,"auto","办理超时，系统自动催办",List.of());
            notify(item,"auto");
        });
    }
}
