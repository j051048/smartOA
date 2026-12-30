package cn.campus.office.platform;

import java.util.*;
import cn.campus.office.platform.MaterialCatalog.Edition;
import cn.campus.office.platform.MaterialRules.Rule;
import static cn.campus.office.platform.OfficeError.conflict;

/** Read-only snapshot. Never select personal details, titles, attachment paths or claim numbers. */
final class MaterialImpact {
    // A supplement in progress replaces its returned version for the purposes of this estimate.
    // A zero amount in that draft is unknown, not the old amount. One row per live form.
    static final String OPEN_FORMS="""
        WITH live AS (
            SELECT c.id,c.school_id,c.state,c.category,c.amount_cents,c.rule_version_id
            FROM campus_claim_revision c
            JOIN campus_submission s ON s.school_id=c.school_id AND s.revision_id=c.id
            LEFT JOIN campus_submission newer ON newer.school_id=c.school_id AND newer.previous_id=c.id
            LEFT JOIN campus_archive a ON a.school_id=c.school_id AND a.revision_id=c.id
            WHERE c.school_id=1 AND c.state IN ('in_review','rejected')
              AND newer.revision_id IS NULL AND a.revision_id IS NULL
        )
        SELECT IF(d.previous_id IS NULL,'draft','rejected') AS kind,
            JSON_UNQUOTE(JSON_EXTRACT(d.form_json,'$.category')) AS category,
            JSON_VALUE(d.form_json,'$.amountCents' RETURNING UNSIGNED) AS cents,
            NULL AS rule_version_id,
            (SELECT JSON_ARRAYAGG(f.material_code) FROM campus_claim_draft_file f WHERE f.draft_id=d.id) AS codes
        FROM campus_claim_draft d
        WHERE d.school_id=1 AND d.state='active' AND (d.previous_id IS NULL OR EXISTS (
            SELECT 1 FROM live c WHERE c.id=d.previous_id AND c.state='rejected'))
        UNION ALL
        SELECT c.state,c.category,c.amount_cents,c.rule_version_id,
            (SELECT JSON_ARRAYAGG(f.material_code) FROM campus_attachment f
                WHERE f.school_id=c.school_id AND f.revision_id=c.id)
        FROM live c WHERE c.state='in_review' OR NOT EXISTS (
            SELECT 1 FROM campus_claim_draft d WHERE d.school_id=c.school_id
                AND d.previous_id=c.id AND d.state='active')
        """;

    record Counts(int total,int changed,int unknown,int unconfirmed,int needsFiles) {}
    record Change(String category,long fromCents,long toCents,Rule before,Rule after,
                  int drafts,int returned,int inReview) {}
    record View(int baseVersion,int nextVersion,boolean previousFormal,boolean formal,
                List<Change> changes,Counts drafts,Counts returned,Counts inReview) {}

    private static final class Tally {
        int total,changed,unknown,unconfirmed,needsFiles;
        Counts snapshot() { return new Counts(total,changed,unknown,unconfirmed,needsFiles); }
    }

    private static boolean differs(boolean previousFormal,Rule before,boolean formal,Rule after) {
        // Reordering a checklist, or editing a policy's name/basis alone, has no effect on submission.
        return previousFormal!=formal || before.confirmed()!=after.confirmed()
            || before.fromCents()!=after.fromCents() || before.toCents()!=after.toCents()
            || before.requirements().size()!=after.requirements().size()
            || !before.requirements().containsAll(after.requirements());
    }

    private static final class Segment {
        final Rule before,after;
        final long lower,upper;
        final boolean changed;
        int drafts,returned,inReview;
        Segment(Rule before,Rule after,boolean changed) {
            this.before=before;
            this.after=after;
            this.changed=changed;
            lower=Math.max(before.fromCents(),after.fromCents());
            upper=Math.min(before.toCents(),after.toCents());
        }
        Change snapshot() {
            return new Change(after.category(),lower,upper,before,after,drafts,returned,inReview);
        }
    }

    private final Tally drafts=new Tally(),returned=new Tally(),inReview=new Tally();
    private final List<Segment> segments=new ArrayList<>();
    private final Edition previous;
    private final boolean formal;

    MaterialImpact(Edition previous,MaterialRules next,boolean formal) {
        this.previous=previous;
        this.formal=formal;
        // Both validated matrices are sorted and gapless. Their intersections form disjoint ranges.
        for(var before:previous.policy().rules()) for(var after:next.rules()) {
            if(!before.category().equals(after.category()) || before.toCents()<after.fromCents()
                    || after.toCents()<before.fromCents()) continue;
            segments.add(new Segment(before,after,differs(previous.policy().formal(),before,formal,after)));
        }
    }

    void count(String kind,String category,long cents,List<String> codes,Edition frozen) {
        Tally tally=switch(kind) {
            case "draft" -> drafts;
            case "rejected" -> returned;
            case "in_review" -> inReview;
            default -> throw conflict("报账状态不可用，请刷新后重试");
        };
        tally.total++;
        var segment=segments.stream().filter(s->s.after.category().equals(category) && s.lower<=cents && cents<=s.upper)
            .findFirst().orElse(null);
        if(segment==null) { tally.unknown++; return; }
        boolean changed=segment.changed;
        if(tally==inReview) {
            // Segment volumes follow today's grid. In-flight impact compares each frozen rule to
            // the proposed one, even if that rule is older than today's version. No retroactive edit.
            segment.inReview++;
            if(frozen==null) throw conflict("在途单据的材料规则版本不可用，请核对历史制度");
            changed=differs(frozen.policy().formal(),frozen.match(category,cents),formal,segment.after);
        } else if(tally==returned) segment.returned++;
        else segment.drafts++;
        if(!changed) return;
        tally.changed++;
        if(formal && !segment.after.confirmed()) tally.unconfirmed++;
        try { segment.after.check(codes); }
        catch(OfficeError e) {
            if(e.status!=400) throw e;
            tally.needsFiles++;
        }
    }

    View view() {
        var changes=segments.stream().filter(s->s.changed).map(Segment::snapshot).toList();
        int version=previous.policy().version();
        return new View(version,version+1,previous.policy().formal(),formal,changes,
            drafts.snapshot(),returned.snapshot(),inReview.snapshot());
    }
}
