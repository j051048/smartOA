package cn.campus.office.platform;

import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.*;
import org.springframework.web.bind.annotation.*;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import static cn.campus.office.platform.OfficeError.invalid;

@RestController @Profile("local")
class AdviceFeedback {
    private final OfficeStore store;
    private final AdviceInputs inputs;
    private final AdviceJobs jobs;
    private final QualitySamples samples;
    AdviceFeedback(OfficeStore store,AdviceInputs inputs,AdviceJobs jobs,QualitySamples samples) {
        this.samples=samples;
        this.store=store; this.inputs=inputs; this.jobs=jobs;
    }

    record Rating(long adviceId,String rating,String reason) {}
    record Submission(Map<String,Object> input,Rating value) {}

    @SuppressWarnings("unchecked")
    static Submission parse(Map<String,Object> body) {
        var fields=new Fields(body).only("input","adviceId","rating","reason");
        if(!(body.get("input") instanceof Map<?,?> input) || !body.containsKey("reason")
            || !(body.get("rating") instanceof String rating) || !Set.of("accurate","partial","wrong").contains(rating))
            throw invalid("请核对建议和评价选项");
        Object reason=body.get("reason");
        if(reason!=null && !Set.of("amount","material","logic","other").contains(reason))
            throw invalid("请选择有效的评价原因");
        return new Submission((Map<String,Object>)input,new Rating(fields.id("adviceId"),rating,(String)reason));
    }

    @PostMapping("/api/v1/ai/advice/feedback")
    @Transactional(isolation=Isolation.READ_COMMITTED)
    public Rating save(@AuthenticationPrincipal Ticket ticket,@RequestBody Map<String,Object> body) {
        var submission=parse(body);
        var value=submission.value();
        var actor=store.writing(ticket.token(),false);
        var plan=inputs.read(actor,submission.input());
        jobs.assertReady(actor.id(),plan,value.adviceId());

        // The locked advice serializes submissions. Use a current read even after waiting for a concurrent rating.
        var previous=store.db.query("""
            SELECT rating,feedback_reason FROM campus_ai_feedback WHERE school_id=1 AND advice_id=? FOR UPDATE
            """,(r,n)->new Rating(value.adviceId(),r.getString(1),r.getString(2)),value.adviceId());
        if(previous.contains(value)) return value;
        store.db.update("""
            INSERT INTO campus_ai_feedback(school_id,advice_id,rating,feedback_reason,feedback_at)
            VALUES (1,?,?,?,UTC_TIMESTAMP(3))
            ON DUPLICATE KEY UPDATE rating=?,feedback_reason=?,feedback_at=UTC_TIMESTAMP(3)
            """,value.adviceId(),value.rating(),value.reason(),value.rating(),value.reason());
        store.audit(actor.id(),previous.isEmpty()?"ai_advice_feedback":"ai_advice_feedback_edit",value.adviceId());
        if(actor.has("finance") && !value.rating().equals("accurate"))
            samples.collect(actor.id(),()->QualitySamples.advice(plan));
        return value;
    }
}
