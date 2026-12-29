package cn.campus.office.platform;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.math.BigDecimal;
import java.sql.*;
import java.time.*;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;
import cn.campus.office.platform.OfficeStore.Account;
import cn.campus.office.platform.RepairFlow.Role;
import static cn.campus.office.platform.OfficeError.*;

@Service @Profile("local")
class RepairOrders {
    private final OfficeStore store;
    private final JdbcTemplate db;
    private final RepairProviders providers;
    private final BudgetService budgets;
    private final ObjectMapper mapper;
    private final WxEvents wx;
    private final ApprovalRouting routing;
    private final RepairFollowups followups;
    private final RepairOfficial official;
    RepairOrders(OfficeStore store,RepairProviders providers,BudgetService budgets,ObjectMapper mapper,WxEvents wx,
                 ApprovalRouting routing,RepairFollowups followups,RepairOfficial official) {
        this.followups=followups; this.official=official;
        this.wx=wx; this.routing=routing;
        this.store=store; db=store.db; this.providers=providers; this.budgets=budgets; this.mapper=mapper;
    }

    record Proof(long id,String name,int size) {}
    record Source(long id,String no,String place,long amountCents,int quoteVersion,String description,List<Proof> files) {}
    record Row(long id,String no,int version,String title,String place,String applicant,String unitName,
        String state,String worker,long amountCents,int quoteVersion,String createdAt,String updatedAt,
        boolean mine,boolean todo,List<String> actions,boolean overdue,String approver,int assignment,
        RepairFollowups.Status followup) {}
    record Event(int version,String action,String actor,String note,long amountCents,int quoteVersion,
        String basis,String createdAt,List<Proof> files) {}
    record Detail(@JsonUnwrapped Row row,String description,Long providerId,List<Event> events,
        String budgetHint,Long claimId,String claimNo,String claimState,List<RepairFollowups.Reminder> reminders) {}
    record Draft(long repairId,String category,long amountCents,String title,String description,Source source) {}

    record Job(long id,String no,int version,long owner,long unit,String applicant,String unitName,
        String title,String place,String description,Long provider,long binding,int since,String worker,
        RepairFlow flow,Instant created,Instant updated,String summary,String claimNo,long reviewer,String approver,
        long delegation) {
        Role role(Account user) {
            if(admin(user)) return Role.DISPATCH;
            if(user.has("teacher") && owner==user.id()) return Role.OWNER;
            // Historical quotes predating named assignments remain readable, never actionable.
            boolean historical=reviewer==0 && !"pricing".equals(flow.state()) && !"pricing".equals(flow.prior());
            if(flow.quote()>0 && user.eligible(1,unit) && owner!=user.id() && !Objects.equals(provider,user.id())
                && (historical || reviewer==user.id()))
                return Role.HEAD;
            if(user.repairWorker() && Objects.equals(provider,user.id()) && flow.assigned()) return Role.WORKER;
            return null;
        }
        Row row(Role role,RepairFollowups.Status status) {
            boolean overdue=status.overdue(Instant.now());
            boolean todo=flow.todo(role) || role==Role.DISPATCH && (overdue || status.deliveryFailed());
            return new Row(id,no,version,title,place,applicant,unitName,flow.state(),worker,flow.amount(),flow.quote(),
                created.toString(),updated.toString(),role==Role.OWNER,todo,flow.actions(role),
                overdue,role!=Role.WORKER && flow.todo(Role.HEAD)?approver:"",provider==null?0:since,status);
        }
    }
    private static boolean admin(Account a) { return a.has("administrator") || a.has("super_admin"); }
    private static Job read(ResultSet r,Map<Long,Long> bindings,RepairProviders providers) throws SQLException {
        Long pid=r.getObject("provider_id")==null?null:r.getLong("provider_id");
        long binding=r.getLong("provider_binding_version");
        boolean enabled=pid!=null && binding>0 && bindings.computeIfAbsent(pid,providers::activeVersion)==binding;
        var flow=new RepairFlow(r.getString("state"),r.getString("prior_state"),r.getInt("quote_version"),
            r.getLong("amount_cents"),enabled);
        return new Job(r.getLong("id"),r.getString("repair_no"),r.getInt("version_no"),r.getLong("owner_id"),
            r.getLong("unit_id"),r.getString("applicant"),r.getString("unit_name"),r.getString("title"),
            r.getString("place"),r.getString("description"),pid,binding,r.getInt("assigned_at_version"),
            r.getString("worker"),flow,r.getTimestamp("created_at").toInstant(),r.getTimestamp("updated_at").toInstant(),
            r.getString("source_description"),r.getString("claim_no"),r.getLong("reviewer"),
            r.getString("approver"),r.getLong("delegation_id"));
    }
    private static final String JOBS="""
        SELECT r.*,COALESCE(d.agent_id,f.user_id) AS reviewer,COALESCE(head.display_name,'') AS approver,d.id AS delegation_id
        FROM campus_repair r
        LEFT JOIN campus_flow_repair f ON f.school_id=r.school_id AND f.repair_id=r.id
        LEFT JOIN campus_flow_active d ON d.school_id=r.school_id AND d.unit_id=r.unit_id AND d.stage=1
            AND d.user_id=f.user_id AND d.agent_id<>r.owner_id AND d.agent_id<>r.provider_id AND r.state='pricing'
        LEFT JOIN campus_user head ON head.school_id=r.school_id AND head.id=COALESCE(d.agent_id,f.user_id)
        WHERE r.school_id=1
        """;
    static Optional<Job> find(JdbcTemplate db,RepairProviders providers,long id,boolean lock) {
        return db.query(JOBS+" AND r.id=?"+(lock?" FOR UPDATE":""),
            (r,n)->read(r,new HashMap<>(),providers),id).stream().findFirst();
    }
    private Job get(long id,boolean lock) {
        return find(db,providers,id,lock).orElseThrow(OfficeError::forbidden);
    }
    List<Row> list(Account a,boolean desk) {
        if(!admin(a) && !a.has("teacher") && !a.has("department_head") && !a.repairWorker())
            return List.of();
        var bindings=new HashMap<Long,Long>();
        var jobs=new ArrayList<Job>();
        db.query(JOBS+"""
            AND (? OR r.owner_id=? OR (r.unit_id=? AND r.quote_version>0) OR r.provider_id=?)
            ORDER BY r.updated_at DESC,r.id DESC
            """,r->{
            var job=read(r,bindings,providers);
            var role=job.role(a);
            if(role!=null) jobs.add(job);
        },admin(a),a.has("teacher")?a.id():0,a.has("department_head")?a.unitId():0,a.repairWorker()?a.id():0);
        var statuses=followups.summaries(jobs,admin(a));
        return jobs.stream().map(j->j.row(j.role(a),statuses.get(j.id())))
            .filter(row->!desk || row.mine || row.todo).toList();
    }
    private List<Event> history(Job j,Role role) {
        var events=new LinkedHashMap<Integer,Event>();
        int from=role==Role.WORKER?j.since:0;
        db.query("""
            SELECT * FROM campus_repair_event WHERE school_id=1 AND repair_id=?
            AND (version_no=1 OR version_no>=?) ORDER BY version_no
            """,r->{
            int version=r.getInt("version_no");
            String action=r.getString("action_code");
            if(role==Role.WORKER && Set.of("submit","convert").contains(action)) return;
            events.put(version,new Event(version,action,r.getString("actor_name"),r.getString("note"),
                r.getLong("amount_cents"),r.getInt("quote_version"),r.getString("basis"),
                r.getTimestamp("created_at").toInstant().toString(),new ArrayList<>()));
        },j.id,from);
        db.query("""
            SELECT f.version_no,u.id,u.file_name,u.file_size FROM campus_repair_file f
            JOIN campus_upload u ON u.school_id=f.school_id AND u.id=f.upload_id
            WHERE f.school_id=1 AND f.repair_id=? ORDER BY f.version_no,u.id
            """,r->{
            var e=events.get(r.getInt(1));
            if(e!=null) e.files.add(new Proof(r.getLong(2),r.getString(3),r.getInt(4)));
        },j.id);
        return List.copyOf(events.values());
    }
    private String hint(Job j,Role role) {
        if(j.flow.amount()==0 || !(role==Role.OWNER || role==Role.HEAD) || j.claimNo!=null) return "";
        var plan=budgets.overview(Budgets.currentYear(),null);
        var unit=plan.units().stream().filter(x->x.unitId()==j.unit).findFirst();
        if(unit.isEmpty()) return "本年度暂无部门项目额度，提交前请联系财务核实。";
        var u=unit.get();
        long ceiling=u.projects().stream().mapToLong(p->p.balance().availableCents()).max().orElse(0);
        return "部门可用 "+BigDecimal.valueOf(u.balance().availableCents(),2)+" 元，单个项目最多可用 "+
            BigDecimal.valueOf(ceiling,2)+" 元。"+(ceiling<j.flow.amount()?"当前报价超出可选项目余额。":"")+
            "仅供试算，正式报账提交时占用。";
    }
    Detail detail(Account a,long id) {
        return detail(a,id,null);
    }
    Detail detail(Account a,long id,Integer assignment) {
        Job j=get(id,false);
        if(assignment!=null && (assignment<=0 || !a.has("vendor") || j.role(a)!=Role.WORKER
            || j.since!=assignment || !official.canOpen(a.id(),id,assignment))) throw forbidden();
        return detail(j,a,j.role(a));
    }
    Detail remind(Account a,long id,long version) {
        if(!admin(a)) throw forbidden();
        Job j=get(id,true);
        if(j.version!=version) throw conflict("工单已更新，请重新核对处理人");
        followups.send(j,a);
        return detail(j,a,Role.DISPATCH);
    }
    private Detail detail(Job j,Account a,Role role) {
        if(role==null) throw forbidden();
        record Link(long id,String state) {}
        var link=role==Role.OWNER && j.claimNo!=null?db.query("""
            SELECT id,state FROM campus_claim_revision WHERE school_id=1 AND claim_no=? AND submitter_id=?
            ORDER BY revision_no DESC LIMIT 1
            """,(r,n)->new Link(r.getLong(1),r.getString(2)),j.claimNo,a.id()).stream().findFirst().orElse(null):null;
        var status=followups.summaries(List.of(j),role==Role.DISPATCH).get(j.id());
        return new Detail(j.row(role,status),j.description,j.provider,history(j,role),hint(j,role),
            link==null?null:link.id,link==null?"":j.claimNo,link==null?"":link.state.equals("approved")?"archived":link.state,
            followups.history(j,a,role));
    }
    Draft draft(Account a,long id) {
        Job j=get(id,false);
        if(j.role(a)!=Role.OWNER) throw forbidden();
        if(!j.flow.state().equals("draft")) throw conflict("请先验收并生成维修报账草稿");
        var files=db.query("""
            SELECT u.id,u.file_name,u.file_size FROM campus_repair_file f
            JOIN campus_upload u ON u.id=f.upload_id AND u.school_id=f.school_id
            WHERE f.school_id=1 AND f.repair_id=? AND f.is_source ORDER BY f.version_no,u.id
            """,(r,n)->new Proof(r.getLong(1),r.getString(2),r.getInt(3)),id);
        var source=new Source(id,j.no,j.place,j.flow.amount(),j.flow.quote(),j.summary,files);
        return new Draft(id,"repair",j.flow.amount(),"维修 · "+j.title,j.summary,source);
    }

    private List<Long> uploads(Fields f) {
        var files=f.list("attachmentIds",4).stream().map(Fields::positive).toList();
        if(new HashSet<>(files).size()!=files.size()) throw invalid("请勿重复选择相同的照片");
        return files;
    }
    private void recordEvent(long id,int version,Account a,String action,String note,RepairFlow flow,
                             String basis,List<Long> uploads) {
        db.update("""
            INSERT INTO campus_repair_event(school_id,repair_id,version_no,action_code,actor_id,actor_name,note,
               amount_cents,quote_version,basis) VALUES(1,?,?,?,?,?,?,?,?,?)
            """,id,version,action,a.id(),a.name(),note,flow.amount(),flow.quote(),basis);
        for(long file:uploads.stream().sorted().toList()) {
            var key=db.queryForList("""
                SELECT object_key FROM campus_upload WHERE school_id=1 AND id=? AND owner_id=?
                AND media_type IN ('image/jpeg','image/png') FOR UPDATE
                """,String.class,file,a.id()).stream().findFirst().orElseThrow(()->invalid("请选用本人新上传的现场照片"));
            if(store.count("SELECT COUNT(*) FROM campus_attachment WHERE school_id=1 AND object_key=?",key)>0)
                throw conflict("照片已用于报账");
            if(store.count("SELECT COUNT(*) FROM campus_claim_draft_file WHERE upload_id=?",file)>0)
                throw conflict("照片已保存在报账草稿，请另选现场照片");
            db.update("INSERT INTO campus_repair_file(school_id,repair_id,version_no,upload_id) VALUES(1,?,?,?)",id,version,file);
        }
        store.audit(a.id(),"repair_"+action,id);
    }
    Detail create(Account a,Map<String,Object> body) {
        if(!a.has("teacher")) throw forbidden();
        var f=new Fields(body).only("requestId","title","place","description","attachmentIds");
        String key=f.text("requestId",64);
        if(!key.matches("[a-zA-Z0-9_-]{12,64}")) throw invalid("请核对请求号");
        String title=f.text("title",80),place=f.text("place",120),description=f.text("description",1000);
        var photos=uploads(f);
        var hash=OfficeStore.digest(mapper.writeValueAsBytes(List.of(title,place,description,photos)));
        db.queryForObject("SELECT id FROM campus_user WHERE school_id=1 AND id=? FOR UPDATE",Long.class,a.id());
        var prior=db.query("""
            SELECT id,request_hash FROM campus_repair WHERE school_id=1 AND owner_id=? AND request_id=?
            """,(r,n)->{
            if(!Arrays.equals(hash,r.getBytes(2))) throw conflict("同一请求号不能用于不同报修");
            return r.getLong(1);
        },a.id(),key);
        if(!prior.isEmpty()) return detail(a,prior.getFirst());
        String code="WX-"+UUID.randomUUID().toString().replace("-","").substring(0,12).toUpperCase(Locale.ROOT);
        db.update("""
            INSERT INTO campus_repair(school_id,repair_no,owner_id,request_id,request_hash,applicant,unit_id,
               unit_name,title,place,description) VALUES(1,?,?,?,?,?,?,?,?,?,?)
            """,code,a.id(),key,hash,a.name(),a.unitId(),a.unitName(),title,place,description);
        long id=store.insertedId();
        recordEvent(id,1,a,"create","",new RepairFlow("new","",0,0,false),"",photos);
        var created=get(id,false);
        wx.repair(created,a,"create");
        return detail(created,a,Role.OWNER);
    }
    private static String trim(String s,int limit) {
        return s.codePointCount(0,s.length())<=limit?s:s.substring(0,s.offsetByCodePoints(0,limit-1))+"…";
    }
    private String prepare(Job j) {
        var entries=history(j,Role.OWNER);
        var quote=entries.stream().filter(e->"quote".equals(e.action) && e.quoteVersion==j.flow.quote()).findFirst().orElseThrow();
        var finish=entries.stream().filter(e->"finish".equals(e.action)).reduce((a,b)->b).orElseThrow();
        // Only the accepted completion and the final quote are shared with claim reviewers.
        db.update("UPDATE campus_repair_file SET is_source=1 WHERE school_id=1 AND repair_id=? AND version_no IN (?,?)",
            j.id,quote.version,finish.version);
        return "来源工单 "+j.no+" · "+j.place+"\n维修方 "+j.worker+"\n已批报价 V"+quote.quoteVersion+" · "+
            BigDecimal.valueOf(j.flow.amount(),2)+" 元\n费用明细 "+trim(quote.note,200)+"\n费用依据 "+
            trim(quote.basis,180)+"\n完工记录 "+trim(finish.note,200);
    }
    Detail act(Account a,long id,Map<String,Object> body) {
        Job j=get(id,true);
        var role=j.role(a);
        if(role==null) throw forbidden();
        var f=new Fields(body);
        String action=f.text("action",20);
        switch(action) {
            case "assign" -> f.only("version","action","note","providerId");
            case "quote" -> f.only("version","action","note","amountCents","basis","attachmentIds");
            case "finish","progress" -> f.only("version","action","note","attachmentIds");
            default -> f.only("version","action","note");
        }
        long version=f.id("version");
        if("convert".equals(action) && role==Role.OWNER && "draft".equals(j.flow.state())
            && (version==j.version || version==j.version-1)) return detail(j,a,role);
        if(j.version!=version) throw conflict("工单或报价已变化，请刷新后按最新版本处理");
        long cents=action.equals("quote")?f.id("amountCents"):0;
        var next=j.flow.apply(role,action,cents);
        boolean needsNote=Set.of("reject","decline","pause","return","terminate","quote","finish","rework","progress").contains(action);
        String note=f.text("note",500,needsNote),basis=action.equals("quote")?f.text("basis",500):"";
        boolean optionalPhotos=action.equals("progress") && body.containsKey("attachmentIds")
            && !List.of().equals(body.get("attachmentIds"));
        List<Long> photos=Set.of("quote","finish").contains(action) || optionalPhotos?uploads(f):List.of();
        Long provider=j.provider;
        int since=j.since;
        String worker=j.worker,summary=j.summary;
        long binding=j.binding;
        if(action.equals("assign")) {
            provider=f.id("providerId");
            var p=providers.get(provider);
            if(!p.available()) throw conflict("请选用已启用且签约有效的维修人员");
            if(Objects.equals(j.provider,provider) && j.flow.assigned()) throw conflict("请改派给其他维修人员");
            binding=providers.bindingVersion(provider);
            since=j.version+1;
            worker=p.company().isBlank()?p.name():p.company()+" · "+p.name();
            note=worker+(note.isEmpty()?"":"，"+note);
        } else if(action.equals("decline")) {
            provider=null; binding=0; worker="";
        } else if(action.equals("quote")) {
            var head=routing.head(j.owner,j.unit);
            db.update("""
                INSERT INTO campus_flow_repair(school_id,repair_id,user_id) VALUES(1,?,?)
                ON DUPLICATE KEY UPDATE user_id=?
                """,id,head.id(),head.id());
        } else if(action.equals("convert")) {
            summary=prepare(j);
        }
        db.update("""
            UPDATE campus_repair SET state=?,prior_state=?,provider_id=?,provider_binding_version=?,worker=?,
              assigned_at_version=?,amount_cents=?,quote_version=?,version_no=version_no+1,source_description=?,
              updated_at=UTC_TIMESTAMP(3) WHERE school_id=1 AND id=?
            """,next.state(),next.prior(),provider,binding,worker,since,next.amount(),next.quote(),summary,id);
        recordEvent(id,j.version+1,a,action,note,next,basis,photos);
        if(role==Role.HEAD && j.delegation>0) {
            String result=switch(action) {
                case "approve" -> "通过";
                case "return" -> "退回";
                default -> "终止";
            };
            ApprovalRouting.record(store,a,"代理审批",j.no+" · 维修报价 V"+j.flow.quote()+" "+result,
                "临时代理 #"+j.delegation,"repair",id);
        }
        var updated=get(id,false);
        wx.repair(updated,a,action);
        // Declining a repair or deciding a delegated quote removes subsequent access.
        return detail(updated,a,role);
    }
    // Called in the same transaction as the budget hold and the entire four-stage route.
    void attach(Account actor,long id,String category,long amount,String no,boolean resubmit) {
        Job j=get(id,true);
        if(j.role(actor)!=Role.OWNER) throw forbidden();
        if(j.unit!=actor.unitId()) throw conflict("申请人部门已变更，请联系行政核对原工单");
        if(!"repair".equals(category) || j.flow.amount()!=amount || amount<1)
            throw conflict("维修类别及金额必须与已验收的最终批复一致");
        if(resubmit) {
            if(!no.equals(j.claimNo)) throw conflict("退回重提须沿用原维修工单");
            return;
        }
        if(!"draft".equals(j.flow.state()) || j.claimNo!=null)
            throw conflict("请先生成维修报账草稿，同一工单不能重复报账");
        db.update("""
            UPDATE campus_repair SET state='submitted',claim_no=?,version_no=version_no+1,updated_at=UTC_TIMESTAMP(3)
            WHERE school_id=1 AND id=?
            """,no,id);
        recordEvent(id,j.version+1,actor,"submit","已提交维修报账",j.flow,"",List.of());
    }
    boolean canUpload(Account a) {
        return list(a,true).stream().anyMatch(row->row.actions.contains("quote") || row.actions.contains("finish"));
    }
    boolean mayDownload(Account a,long upload) {
        return db.query("SELECT repair_id,version_no FROM campus_repair_file WHERE school_id=1 AND upload_id=?",
            (r,n)->{
                Job j=get(r.getLong(1),false);
                var role=j.role(a);
                int version=r.getInt(2);
                return role!=null && (role!=Role.WORKER || version==1 || version>=j.since);
            },upload).stream().findFirst().orElse(false);
    }
}
