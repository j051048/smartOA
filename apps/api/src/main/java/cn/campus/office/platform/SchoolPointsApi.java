package cn.campus.office.platform;

import java.time.YearMonth;
import java.util.Map;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.invalid;

@RestController @Profile("local")
@RequestMapping("/api/v1/admin/commercial")
class SchoolPointsApi {
    private final OfficeStore store;
    private final SchoolPoints points;
    SchoolPointsApi(OfficeStore store,SchoolPoints points) {
        this.store=store;
        this.points=points;
    }

    @GetMapping
    public SchoolPoints.Board board(@AuthenticationPrincipal Ticket t,@RequestParam Map<String,String> args) {
        if(args.keySet().stream().anyMatch(k->!k.equals("month")))throw invalid("请核对查询月份");
        return points.board(t.user(),args.get("month"));
    }

    @PostMapping
    public SchoolPoints.Board simulate(@AuthenticationPrincipal Ticket t,@RequestBody Map<String,Object> body) {
        // Commit the plan and release the school write lock before the read-only aggregate query.
        points.configure(t.token(),body);
        return points.board(t.user(),((String)body.get("month")).strip());
    }

    @GetMapping("/usage") @Transactional(readOnly=true,isolation=Isolation.REPEATABLE_READ)
    public PointUsage.Report usage(@AuthenticationPrincipal Ticket t,@RequestParam Map<String,String> args) {
        SchoolPoints.requireRoot(t.user());
        return PointUsage.report(store.db,PointUsage.Query.parse(args,YearMonth.from(AnnouncementRules.today())));
    }
}
