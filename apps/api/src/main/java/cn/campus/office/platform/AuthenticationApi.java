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
        var form=new Fields(body).only("username","password","newPassword","otp");
        var current=form.password("password");
        // Same lock order as directory edits. Only fully verified logins clear failures and issue sessions.
        store.db.queryForObject("SELECT id FROM campus_school WHERE id=1 FOR SHARE",Long.class);
        var user=sessions.verify(form.code("username"),current,false);
        boolean change=store.changeRequired(user.id()), otp=sessions.requiresOtp(user);
        if(!change && body.containsKey("newPassword") || !otp && body.containsKey("otp"))
            throw invalid("账号安全设置已变化，请返回登录重试");
        if(change && !body.containsKey("newPassword") || otp && !body.containsKey("otp")) {
            if(change && otp) return Map.of("passwordChangeRequired",true,"otpRequired",true);
            return Map.of(change?"passwordChangeRequired":"otpRequired",true);
        }
        if(otp) sessions.checkOtp(user.id(),body.get("otp"));
        if(change) sessions.replacePassword(user.id(),current,form.password("newPassword"));
        else store.db.update("UPDATE campus_credential SET failed_attempts=0,locked_until=NULL WHERE school_id=1 AND user_id=?",user.id());
        return sessions.issue(user,"login");
    }

    @GetMapping("/me")
    public Object me(@AuthenticationPrincipal Ticket ticket) { return ticket.user(); }

    @PostMapping("/logout") @Transactional
    public Object logout(@AuthenticationPrincipal Ticket ticket) {
        store.db.update("DELETE FROM campus_session WHERE school_id=1 AND token_hash=?",store.sessionHash(ticket.token()));
        store.audit(ticket.user().id(),"logout",ticket.user().id());
        return Map.of("ok",true);
    }

    @PostMapping("/password") @Transactional(noRollbackFor=CampusSessions.LoginError.class)
    public Object password(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var fields=new Fields(body).only("currentPassword","newPassword");
        var actor=store.writing(ticket.token(),false);
        var current=fields.password("currentPassword");
        sessions.verify(actor.username(),current,true);
        sessions.replacePassword(actor.id(),current,fields.password("newPassword"));
        return Map.of("ok",true);
    }
}
