package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.*;

@RestController
@Profile("local")
@RequestMapping("/api/v1/auth")
class AuthenticationApi {
    private final OfficeStore store;
    private final CampusSessions sessions;
    AuthenticationApi(OfficeStore store,CampusSessions sessions) {
        this.store=store;
        this.sessions=sessions;
    }

    @PostMapping("/login")
    @Transactional(noRollbackFor=CampusSessions.LoginError.class)
    public Object login(@RequestBody Map<String,Object> body) {
        var form=new Fields(body).only("username","password");
        var user=sessions.verify(form.code("username"),form.password("password"),false);
        return sessions.issue(user,"login");
    }

    @GetMapping("/me")
    public Object me(@AuthenticationPrincipal Ticket ticket) { return ticket.user(); }

    @PostMapping("/logout") @Transactional
    public Object logout(@AuthenticationPrincipal Ticket ticket) {
        store.db.update("DELETE FROM campus_session WHERE school_id=1 AND token_hash=?",store.tokenHash(ticket.token()));
        store.audit(ticket.user().id(),"logout",ticket.user().id());
        return Map.of("ok",true);
    }

    @PostMapping("/password") @Transactional
    public Object password(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var fields=new Fields(body).only("currentPassword","newPassword");
        var actor=store.writing(ticket.token(),false);
        var db=store.db;
        String prior=db.queryForObject("SELECT password_hash FROM campus_credential WHERE school_id=1 AND user_id=? FOR UPDATE",
            String.class,actor.id());
        var next=fields.password("newPassword");
        if(!store.passwords.matches(fields.password("currentPassword"),prior)) throw invalid("原密码不正确");
        if(store.passwords.matches(next,prior)) throw invalid("新密码不能与原密码相同");
        db.update("UPDATE campus_credential SET password_hash=?,failed_attempts=0,locked_until=NULL WHERE school_id=1 AND user_id=?",
            store.hashPassword(next),actor.id());
        db.update("DELETE FROM campus_session WHERE school_id=1 AND user_id=?",actor.id());
        store.audit(actor.id(),"change_password",actor.id());
        return Map.of("ok",true);
    }
}
