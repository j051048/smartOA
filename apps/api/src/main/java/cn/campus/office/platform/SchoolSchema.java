package cn.campus.office.platform;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.stream.Collectors;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;

/** Only the migration job can adopt, modify or repair migration history. */
final class SchoolSchema {
    private SchoolSchema() {}
    record Entry(int version,String name,String hash,String state) {}
    static final String GUIDANCE=" Run: node scripts/school-migrate.mjs plan, then node scripts/school-migrate.mjs apply (in the migrate job for this school), then node scripts/school-migrate.mjs check. See contracts/schema-migrations.md.";
    static List<Entry> manifest() {
        try {
            var result=new ArrayList<Entry>();
            for(var file:new PathMatchingResourcePatternResolver().getResources("classpath*:db/???_*.sql")) {
                String name=Objects.requireNonNull(file.getFilename());
                var text=file.getContentAsString(StandardCharsets.UTF_8).replace("\r\n","\n");
                String hash=HexFormat.of().formatHex(OfficeStore.digest(text.getBytes(StandardCharsets.UTF_8)));
                result.add(new Entry(Integer.parseInt(name.substring(0,3)),name,hash,"applied"));
            }
            result.sort(Comparator.comparingInt(Entry::version));
            if(result.size()<39) throw new IllegalStateException("Incomplete SQL resources.");
            for(int i=0;i<result.size();i++) if(result.get(i).version()!=i+1)
                throw new IllegalStateException("SQL versions must be contiguous.");
            return List.copyOf(result);
        } catch(IOException e) { throw new IllegalStateException("Cannot load SQL resources.",e); }
    }
    static void verifyHistory(OfficeStore store,boolean required) {
        if(!required && store.count("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='campus_schema_history'")==0)
            return; // Existing single-host schools may adopt explicitly after their next verified backup.
        var rows=store.db.query("""
            SELECT version_no,script_name,sha256,IF(finished_at IS NULL,'incomplete',state)
            FROM campus_schema_history ORDER BY version_no
            """,(r,i)->new Entry(r.getInt(1),r.getString(2),r.getString(3),r.getString(4)));
        check(manifest(),rows);
    }
    static String pendingSummary(OfficeStore store) {
        try {
            var rows=store.db.query("""
                SELECT version_no,script_name,sha256,IF(finished_at IS NULL,'incomplete',state)
                FROM campus_schema_history ORDER BY version_no
                """,(r,i)->new Entry(r.getInt(1),r.getString(2),r.getString(3),r.getString(4)));
            var files=manifest();
            for(int i=0;i<Math.min(rows.size(),files.size());i++) {
                var file=files.get(i);
                var row=rows.get(i);
                if(!Set.of("applied","baseline").contains(row.state()))
                    return "Migration "+String.format("%03d",row.version())+" ("+row.name()+") is incomplete ("+row.state()+"); do not delete history rows. Inspect with school-migrate.mjs plan before recovery.";
                if(row.version()!=file.version() || !file.name().equals(row.name()) || !file.hash().equals(row.hash()))
                    return "Migration history differs from this API at "+file.name()+": recorded version "+row.version()+" "+row.name()+" state "+row.state()+". Inspect with school-migrate.mjs plan.";
            }
            if(rows.size()<files.size()) {
                var names=files.subList(rows.size(),files.size()).stream().map(Entry::name).collect(Collectors.joining(", "));
                return "Recorded migrations: "+rows.size()+" of "+files.size()+". Pending: "+names+".";
            }
            if(rows.size()>files.size())
                return "Database migration history has "+rows.size()+" entries but this API ships "+files.size()+"; deploy the API and migrate bundle from the same revision.";
            return "Migration history does not match this API's bundle; inspect it with school-migrate.mjs plan.";
        } catch(RuntimeException unavailable) {
            return "Migration history could not be read; run school-migrate.mjs plan against the configured database.";
        }
    }
    static void check(List<Entry> files,List<Entry> rows) {
        if(rows.size()<files.size()) {
            var names=files.subList(rows.size(),files.size()).stream().map(Entry::name).collect(Collectors.joining(", "));
            throw new IllegalStateException("School migrations incomplete: recorded "+rows.size()+" of "+files.size()+". Pending: "+names+"."+GUIDANCE);
        }
        if(rows.size()>files.size())
            throw new IllegalStateException("School migration history is newer than this API: database has "+rows.size()+" entries, bundle has "+files.size()+". Deploy the API and migrate bundle from the same revision."+GUIDANCE);
        for(int i=0;i<files.size();i++) {
            var file=files.get(i);
            var row=rows.get(i);
            if(row.version()!=file.version() || !file.name().equals(row.name()) || !file.hash().equals(row.hash())
                || !Set.of("applied","baseline").contains(row.state()))
                throw new IllegalStateException("School migration verification failed at "+file.version()+": recorded version "+row.version()+" "+row.name()+" state "+row.state()+". Do not delete history rows; inspect with school-migrate.mjs plan."+GUIDANCE);
        }
    }
}
