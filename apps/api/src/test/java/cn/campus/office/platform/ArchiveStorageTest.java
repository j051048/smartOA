package cn.campus.office.platform;

import java.io.*;
import java.util.*;
import java.util.zip.*;
import org.junit.jupiter.api.Test;
import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.*;

class ArchiveStorageTest {
    private static ArchiveEvidence.Part page(int n,byte[] content) {
        return new ArchiveEvidence.Part(n,"page",100+(n-1)/30,1+(n-1)%30,content.length,
            ArchiveEvidence.hash(content),"原件.pdf","image/jpeg");
    }

    @Test void stagingStaysBoundedForEightThirtyPageDocuments() throws Exception {
        final int size=64*1024;
        var parts=new ArrayList<ArchiveEvidence.Part>();
        try(var buffer=new ArchivePageBuffer()) {
            for(int n=1;n<=240;n++) {
                var bytes=new byte[size];
                new Random(n).nextBytes(bytes);
                parts.add(page(n,bytes));
                buffer.add(n,bytes);
                assertTrue(buffer.retainedBytes()<=4*1024*1024);
            }
            assertEquals(4*1024*1024,buffer.retainedBytes());
            for(var p:parts)assertEquals(p.sha256(),ArchiveEvidence.hash(buffer.take(p)));
            assertEquals(0,buffer.retainedBytes());
            assertThrows(ArchiveEvidence.Damaged.class,()->buffer.take(parts.getLast()));
        }
    }

    @Test void encryptedSpillMustMatchTheManifestBeforeInsertion() throws Exception {
        try(var buffer=new ArchivePageBuffer(0)) {
            buffer.add(1,"wrong".getBytes(UTF_8));
            assertThrows(ArchiveEvidence.Damaged.class,()->buffer.take(page(1,"right".getBytes(UTF_8))));
        }
    }

    @Test void zipStreamsLargeBinariesAndPreservesOrderedChecksums() throws Exception {
        var binary=new byte[2*1024*1024+13];
        new Random(57).nextBytes(binary);
        var preview=page(2,binary);
        var original=new ArchiveEvidence.Part(1,"original",100,0,binary.length,preview.sha256(),"原件.pdf","application/pdf");
        var items=List.of(original,preview);
        var destination=new ByteArrayOutputStream();
        var sums=new StringBuilder();
        try(var archive=new ArchivePackage(destination)) {
            for(var part:items) {
                archive.putFile(part,new ByteArrayInputStream(binary) {
                    @Override public int read(byte[] b,int offset,int len) {
                        assertTrue(len<=64*1024);
                        return super.read(b,offset,Math.min(4093,len));
                    }
                });
                sums.append(part.sha256()).append("  ").append(ArchivePackage.path(part)).append('\n');
            }
            archive.finish();
        }
        try(var zip=new ZipInputStream(new ByteArrayInputStream(destination.toByteArray()),UTF_8)) {
            for(var part:items) {
                assertEquals(ArchivePackage.path(part),zip.getNextEntry().getName());
                assertArrayEquals(binary,zip.readAllBytes());
            }
            assertEquals("SHA256SUMS.txt",zip.getNextEntry().getName());
            assertEquals(sums.toString(),new String(zip.readAllBytes(),UTF_8));
            assertNull(zip.getNextEntry());
        }
    }

    @Test void truncatedExtendedOrReplacedPayloadsFailTheSecondCheck() throws Exception {
        var manifest=page(1,"original".getBytes(UTF_8));
        for(var bad:List.of("origina","originalx","changed!")) {
            try(var archive=new ArchivePackage(OutputStream.nullOutputStream())) {
                var data=new ByteArrayInputStream(bad.getBytes(UTF_8));
                assertThrows(ArchiveEvidence.Damaged.class,()->archive.putFile(manifest,data));
            }
        }
    }
}
