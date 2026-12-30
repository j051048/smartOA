package cn.campus.office.platform;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

class DeliveryApiTest {
    private static final ObjectMapper JSON=new ObjectMapper();
    private static final long NOW=1_800_000_000_000L;
    private static final String CODE="schooltest";
    @TempDir Path folder;

    private DeliveryApi.Report read(long now) {
        return DeliveryApi.read(JSON,folder.toString(),CODE,46,"verified",now);
    }
    private DeliveryApi.Report empty(String state) {
        return new DeliveryApi.Report(46,"verified",state,0,0,0,-1,0,List.of());
    }
    private void monitor(DeliveryApi.Monitor sample) throws IOException {
        Files.writeString(folder.resolve(CODE+".delivery.json"),JSON.writeValueAsString(sample));
    }

    @Test void missingMonitorDoesNotHideACompletedRestoreOrInventSuccess() throws IOException {
        assertEquals(empty("missing"),DeliveryApi.read(JSON,"",CODE,46,"verified",NOW));
        Files.writeString(folder.resolve("different.delivery.json"),"{}");
        assertEquals(empty("missing"),read(NOW));
        Files.writeString(folder.resolve(CODE+".restore.json"),JSON.writeValueAsString(new DeliveryApi.Recovery(CODE,NOW-10)));
        assertEquals(new DeliveryApi.Report(46,"verified","missing",0,0,0,-1,NOW-10,List.of()),read(NOW));
        var alerts=List.of("backup_stale","disk_low","certificate_expiring");
        monitor(new DeliveryApi.Monitor(CODE,NOW,NOW+1000,NOW-20,300,alerts));
        assertEquals(new DeliveryApi.Report(46,"verified","live",NOW,NOW+1000,NOW-20,300,NOW-10,alerts),read(NOW+179999));
        assertEquals(new DeliveryApi.Report(46,"verified","stale",NOW,NOW+1000,NOW-20,300,NOW-10,alerts),read(NOW+180000));
    }

    @Test void rejectsForeignAndPrivateDataWithoutDisclosingValues() throws IOException {
        for(var sample:List.of(
            new DeliveryApi.Monitor("other",NOW,0,0,-1,List.of()),
            new DeliveryApi.Monitor(CODE,NOW+60001,0,0,-1,List.of()),
            new DeliveryApi.Monitor(CODE,NOW,0,NOW+1,-1,List.of()),
            new DeliveryApi.Monitor(CODE,NOW,0,0,-2,List.of()),
            new DeliveryApi.Monitor(CODE,NOW,0,0,-1,List.of("service_down","database")),
            new DeliveryApi.Monitor(CODE,NOW,0,0,-1,List.of("backup_failed/private-path")))){
            monitor(sample);
            assertEquals(empty("invalid"),read(NOW));
        }
        monitor(new DeliveryApi.Monitor(CODE,NOW,0,0,0,List.of()));
        Files.writeString(folder.resolve(CODE+".restore.json"),JSON.writeValueAsString(new DeliveryApi.Recovery("other",NOW)));
        assertEquals(empty("invalid"),read(NOW));
    }

    @Test void rejectsUntrustedPathsMalformedOrOversizedFiles() throws IOException {
        assertEquals(empty("invalid"),DeliveryApi.read(JSON,"relative",CODE,46,"verified",NOW));
        assertEquals(empty("invalid"),DeliveryApi.read(JSON,folder.toString(),"../other",46,"verified",NOW));
        var file=folder.resolve(CODE+".delivery.json");
        Files.writeString(file,"{");
        assertEquals(empty("invalid"),read(NOW));
        monitor(new DeliveryApi.Monitor(CODE,NOW,0,0,-1,List.of()));
        Files.writeString(file,Files.readString(file)+" ".repeat(2049));
        assertEquals(empty("invalid"),read(NOW));
    }
}
