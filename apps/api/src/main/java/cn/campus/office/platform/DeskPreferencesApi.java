package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

@RestController @Profile("local")
@RequestMapping("/api/v1/workbench/preferences")
class DeskPreferencesApi {
    private final JdbcTemplate db;
    private final OfficeStore store;
    DeskPreferencesApi(JdbcTemplate db,OfficeStore store) { this.db=db; this.store=store; }
    record Preference(long revision,List<String> keys) {}
    // An isolated, account-wide preference. Never used as a role or service grant.
    private static final String TODO_ORDER = "todo_order";
    private static void checkView(OfficeStore.Account actor,String view) {
        if (!"all".equals(view) && !TODO_ORDER.equals(view) && !actor.has(view)) throw forbidden();
    }
    static Preference parse(Map<String,Object> body) {
        var f=new Fields(body).only("view","keys","revision");
        long version=Integer.valueOf(0).equals(body.get("revision")) ? 0 : f.id("revision");
        if (!(body.get("keys") instanceof List<?> keys) || keys.size()>8) throw invalid("最多设置 8 项常用服务");
        if (TODO_ORDER.equals(f.code("view")) && !keys.equals(List.of("smart")) && !keys.equals(List.of("time")))
            throw invalid("请选择智能排序或时间排序");
        var result=new LinkedHashSet<String>();
        for (Object key:keys) {
            if (!(key instanceof String s) || !s.matches("[a-zA-Z][a-zA-Z0-9_-]{0,31}") || !result.add(s))
                throw invalid("常用服务编号不正确或重复");
        }
        return new Preference(version,List.copyOf(result));
    }

    @GetMapping
    public Preference read(@AuthenticationPrincipal Ticket ticket,@RequestParam(defaultValue="all") String view) {
        var actor=ticket.user();
        checkView(actor,view);
        return db.query("SELECT revision,service_keys FROM campus_desk_preference WHERE school_id=1 AND user_id=? AND view_key=?",
            (rs,n)->new Preference(rs.getLong(1),rs.getString(2).isEmpty()?List.of():List.of(rs.getString(2).split(","))),
            actor.id(),view).stream().findFirst().orElse(new Preference(0,List.of()));
    }

    @PostMapping @Transactional
    public Preference save(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var preference=parse(body);
        String view=new Fields(body).code("view");
        var actor=store.writing(ticket.token(),false);
        checkView(actor,view);
        String keys=String.join(",",preference.keys());
        String changed=TODO_ORDER.equals(view)?"其他设备已修改待办排序，请刷新后再试。":"其他设备已修改常用服务，请重新打开后再保存。";
        if (preference.revision()==0) {
            try {
                db.update("INSERT INTO campus_desk_preference(school_id,user_id,view_key,service_keys,revision) VALUES(1,?,?,?,1)",
                    actor.id(),view,keys);
            } catch (DuplicateKeyException e) { throw conflict(changed); }
        } else if (db.update("""
            UPDATE campus_desk_preference SET service_keys=?,revision=revision+1
             WHERE school_id=1 AND user_id=? AND view_key=? AND revision=?
            """,keys,actor.id(),view,preference.revision())!=1) throw conflict(changed);
        return new Preference(preference.revision()+1,preference.keys());
    }
}
