package cn.campus.office.platform;

import java.io.IOException;
import java.nio.file.*;
import java.time.Instant;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import tools.jackson.databind.ObjectMapper;

/** Read the watcher’s public projection only. No backup paths, credentials, commands or file names
 * are accepted from HTTP, and the application never mounts the actual backup directory. */
@RestController @Profile("local")
class DeliveryApi {
    private final OfficeStore store;
    private final ObjectMapper mapper;
    private final String directory;
    private final int schema=SchoolSchema.manifest().size();
    DeliveryApi(OfficeStore store,ObjectMapper mapper,@Value("${CAMPUS_DELIVERY_DIRECTORY:}") String directory) {
        this.store=store; this.mapper=mapper; this.directory=directory;
    }
    record Report(int expectedSchema,String migration,String state,long checkedAt,long certificateUntil,
                  long backupAt,long freeMiB,long restoreAt,List<String> alerts) {}
    record Monitor(String code,long at,long certificateUntil,long backupAt,long freeMiB,List<String> alerts) {}
    record Recovery(String code,long at) {}

    @GetMapping("/api/v1/admin/delivery")
    public Report status(@AuthenticationPrincipal OfficeSecurity.Ticket ticket) {
        if(ticket==null || !ticket.user().enabled() || !ticket.user().has("super_admin"))throw OfficeError.forbidden();
        String code=store.db.queryForObject("SELECT code FROM campus_school WHERE id=1",String.class);
        String migration="unrecorded";
        if(store.count("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='campus_schema_history'")>0) {
            try { SchoolSchema.verifyHistory(store,true); migration="verified"; }
            catch(IllegalStateException e){ migration="mismatch"; }
        }
        return read(mapper,directory,code,schema,migration,Instant.now().toEpochMilli());
    }

    private static <T> T load(ObjectMapper mapper,Path file,Class<T> type) throws IOException {
        if(Files.notExists(file,LinkOption.NOFOLLOW_LINKS))return null;
        if(!Files.isRegularFile(file,LinkOption.NOFOLLOW_LINKS))throw new IOException();
        try(var input=Files.newInputStream(file,LinkOption.NOFOLLOW_LINKS)) {
            var bytes=input.readNBytes(2049);
            if(bytes.length>2048)throw new IOException();
            return Objects.requireNonNull(mapper.readValue(bytes,type));
        }
    }

    static Report read(ObjectMapper mapper,String directory,String code,int schema,String migration,long now) {
        if(directory.isBlank())return new Report(schema,migration,"missing",0,0,0,-1,0,List.of());
        try {
            var folder=Path.of(directory);
            if(!folder.isAbsolute() || !Files.isDirectory(folder,LinkOption.NOFOLLOW_LINKS) ||
                    !code.matches("[a-z][a-z0-9_]{2,31}"))throw new IOException();
            var restore=load(mapper,folder.resolve(code+".restore.json"),Recovery.class);
            if(restore!=null && (!code.equals(restore.code) || restore.at<=0 || restore.at>now+60000))throw new IOException();
            long date=restore==null?0:restore.at;
            var m=load(mapper,folder.resolve(code+".delivery.json"),Monitor.class);
            if(m==null)return new Report(schema,migration,"missing",0,0,0,-1,date,List.of());
            if(!code.equals(m.code) || m.at<=0 || m.at>now+60000 || m.backupAt<0 || m.backupAt>m.at ||
                m.certificateUntil<0 || m.certificateUntil>253402300799999L || m.freeMiB< -1 ||
                m.alerts.stream().anyMatch(k->!k.matches("service_down|disk_(low|unavailable)|certificate_(expiring|invalid)|backup_(failed|retention|stale|unavailable)|replica_unavailable")))
                throw new IOException();
            return new Report(schema,migration,now-m.at>=180000?"stale":"live",m.at,m.certificateUntil,
                m.backupAt,m.freeMiB,date,List.copyOf(m.alerts));
        }catch(IOException|RuntimeException invalid) {
            return new Report(schema,migration,"invalid",0,0,0,-1,0,List.of());
        }
    }
}
