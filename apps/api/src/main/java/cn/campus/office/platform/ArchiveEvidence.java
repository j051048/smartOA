package cn.campus.office.platform;

import java.io.*;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.sql.ResultSet;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import static cn.campus.office.platform.OfficeError.conflict;

/** The v1 envelope is independent of the current Claim, OCR and rule DTOs. Hash stored bytes, never a re-serialization. */
@Service
@Profile("local")
class ArchiveEvidence {
    static final TypeReference<Map<String,Object>> OBJECT=new TypeReference<>() {};
    private static final int CHUNK=4*1024*1024;
    private final OfficeStore store;
    private final ObjectMapper mapper;
    private final ArchiveReviews reviews;

    ArchiveEvidence(OfficeStore store,ObjectMapper mapper,ArchiveReviews reviews) {
        this.store=store; this.mapper=mapper; this.reviews=reviews;
    }

    record Part(int no,String kind,long attachmentId,int page,int size,String sha256,String name,String mediaType) {}
    record Manifest(int format,long revisionId,String archiveNo,String school,Map<String,Object> claim,
                    long lastCheck,List<Part> parts) {}
    record Seal(byte[] raw,String sha256,Manifest manifest) {}
    record Stored(int no,int size,String sha256,String actual) {}
    private record Root(int version,byte[] raw,String sha256,int count) {}
    private record Original(String type,int size,String hash,byte[] data) {}

    static String hash(byte[] bytes) { return HexFormat.of().formatHex(OfficeStore.digest(bytes)); }

    @Transactional(propagation=Propagation.MANDATORY)
    public void freeze(ClaimAccess.Claim claim) {
        try(var buffer=new ArchivePageBuffer()) {
            freeze(claim,buffer);
        } catch(IOException | GeneralSecurityException failure) {
            throw conflict("无法暂存或核验归档底图，请检查服务临时空间后重试");
        }
    }

    private void freeze(ClaimAccess.Claim claim,ArchivePageBuffer buffer) throws IOException,GeneralSecurityException {
        long id=claim.id();
        var snapshot=reviews.capture(claim);
        var parts=new ArrayList<Part>();
        var missing=new ArrayList<Map<String,Object>>();
        var documents=new HashMap<Long,ArchiveReviews.Annotated>();
        for(Object item:(List<?>)snapshot.get("marks")) {
            var doc=(ArchiveReviews.Annotated)item;
            documents.put(doc.id(),doc);
        }
        for(var file:claim.attachments()) {
            var doc=documents.get(file.id());
            var originals=store.db.query("""
                SELECT u.media_type,OCTET_LENGTH(u.payload),LOWER(HEX(a.content_sha256)),IF(?,u.payload,NULL)
                FROM campus_attachment a JOIN campus_upload u ON u.school_id=a.school_id AND u.object_key=a.object_key
                    AND u.content_sha256=a.content_sha256
                WHERE a.school_id=1 AND a.revision_id=? AND u.id=? AND a.material_code=?
                """,(r,n)->new Original(r.getString(1),r.getInt(2),r.getString(3),r.getBytes(4)),
                doc!=null,id,file.id(),file.code());
            if(originals.size()!=1 || originals.getFirst().size!=file.size())
                throw conflict("原始附件与提交记录不一致，已停止归档，请核对材料");
            var original=originals.getFirst();
            parts.add(new Part(parts.size()+1,"original",file.id(),0,original.size,original.hash,file.name(),original.type));
            if(doc!=null) {
                if(original.data==null || !hash(original.data).equals(original.hash))
                    throw conflict("原始附件与提交记录不一致，已停止归档，请核对材料");
                for(int first=1;first<=doc.pages();first+=6) {
                    var pages=LocalDocumentProcess.archivePages(original.data,first,Math.min(6,doc.pages()-first+1));
                    for(int offset=0;offset<pages.size();offset++) {
                        int page=first+offset;
                        byte[] jpeg=pages.get(offset);
                        if(jpeg!=null) {
                            int no=parts.size()+1;
                            parts.add(new Part(no,"page",file.id(),page,jpeg.length,hash(jpeg),file.name(),"image/jpeg"));
                            buffer.add(no,jpeg);
                        }
                        else missing.add(Map.of("attachmentId",file.id(),"page",page,"reason","归档时未生成预览页"));
                    }
                }
            }
        }
        var detail=new LinkedHashMap<>(snapshot);
        detail.put("missingPages",missing);
        PurchasePortions.capture(store,id,detail);
        if("travel".equals(claim.category())) {
            var trips=store.db.queryForList("""
                SELECT t.travel_no,t.origin,t.destination,CAST(t.start_day AS CHAR) start_day,CAST(t.end_day AS CHAR) end_day,
                  t.amount_cents,t.advance_cents,t.policy_version,p.lodging_cents,p.meal_cents,p.local_cents,p.max_days,
                  p.advance_percent,p.note,CAST(x.expense_json AS CHAR) expense_json
                FROM campus_travel_claim x JOIN campus_travel t ON t.school_id=x.school_id AND t.id=x.travel_id
                JOIN campus_travel_policy p ON p.school_id=t.school_id AND p.version_no=t.policy_version
                WHERE x.school_id=1 AND x.revision_id=?
                """,id);
            if(!trips.isEmpty()) detail.put("travel",trips.getFirst());
        }
        byte[] json=mapper.writeValueAsBytes(detail);
        var digest=MessageDigest.getInstance("SHA-256");
        for(int i=0;i<json.length;i+=CHUNK) {
            int size=Math.min(json.length-i,CHUNK);
            digest.update(json,i,size);
            parts.add(new Part(parts.size()+1,"reviews",0,0,size,HexFormat.of().formatHex(digest.digest()),
                "reviews.json","application/json"));
        }
        long last=store.db.queryForObject("SELECT COALESCE(MAX(id),0) FROM campus_finance_check WHERE school_id=1 AND revision_id=?",Long.class,id);
        String school=store.db.queryForObject("SELECT name FROM campus_school WHERE id=1",String.class);
        var m=new Manifest(1,id,claim.archiveNo(),school,mapper.convertValue(claim,OBJECT),last,parts);
        var raw=mapper.writeValueAsBytes(m);
        store.db.update("""
            INSERT INTO campus_archive_evidence(school_id,revision_id,manifest,sha256,part_count)
            VALUES(1,?,?,?,?)
            """,id,raw,OfficeStore.digest(raw),parts.size());
        int offset=0;
        for(var part:parts) {
            if("original".equals(part.kind)) {
                // Keep the independent immutable copy. Verify the actual bytes when copying
                // inside MySQL, including originals never sent to a preview renderer.
                int copies=store.db.update("""
                    INSERT INTO campus_archive_part(school_id,revision_id,part_no,payload,sha256)
                    SELECT 1,?,?,payload,content_sha256 FROM campus_upload
                    WHERE school_id=1 AND id=? AND content_sha256=UNHEX(?) AND media_type=?
                      AND OCTET_LENGTH(payload)=? AND SHA2(payload,256)=?
                    """,id,part.no,part.attachmentId,part.sha256,part.mediaType,part.size,part.sha256);
                if(copies!=1)throw conflict("原始附件与提交记录不一致，已停止归档，请核对材料");
                continue;
            }
            boolean review="reviews".equals(part.kind);
            var content=review?new ByteArrayInputStream(json,offset,part.size):new ByteArrayInputStream(buffer.take(part));
            store.db.update("""
                INSERT INTO campus_archive_part(school_id,revision_id,part_no,payload,sha256)
                VALUES(1,?,?,?,UNHEX(?))
                """,ps->{
                    ps.setLong(1,id);
                    ps.setInt(2,part.no);
                    ps.setBinaryStream(3,content,part.size);
                    ps.setString(4,part.sha256);
                });
            if(review)offset+=part.size;
        }
    }

    static class Damaged extends OfficeError {
        Damaged() { super(409,"档案完整性校验失败，已停止重印和下载，请核查备份"); }
    }
    static void verify(Manifest m,ClaimAccess.ArchiveKey c,List<Stored> rows) {
        if(m==null || m.format!=1 || m.revisionId!=c.id() || !c.archiveNo().equals(m.archiveNo)
            || m.claim==null || !c.claimNo().equals(m.claim.get("claimNo")) || !c.archiveNo().equals(m.claim.get("archiveNo"))
            || !"archived".equals(m.claim.get("state")) || !Long.toString(c.id()).equals(String.valueOf(m.claim.get("id")))
            || !Integer.toString(c.revision()).equals(String.valueOf(m.claim.get("revision")))
            || !c.archivedAt().equals(m.claim.get("archivedAt"))
            || !Long.toString(c.amountCents()).equals(String.valueOf(m.claim.get("amountCents")))
            || m.parts==null || m.parts.size()!=rows.size()) throw new Damaged();
        if(!(m.claim.get("attachments") instanceof List<?> files)) throw new Damaged();
        var remaining=new HashMap<Long,Map<?,?>>();
        for(var item:files) {
            if(!(item instanceof Map<?,?> file) || !(file.get("id") instanceof Number key)
                || remaining.put(key.longValue(),file)!=null) throw new Damaged();
        }
        var originals=new HashSet<Long>();
        var pages=new HashSet<String>();
        boolean hasReview=false;
        for(int i=0;i<rows.size();i++) {
            var p=m.parts.get(i);
            var row=rows.get(i);
            if(p==null || p.no!=i+1 || row.no!=p.no || row.size!=p.size || p.size<=0
                || !row.actual.equals(p.sha256) || !row.actual.equals(row.sha256)) throw new Damaged();
            if("reviews".equals(p.kind)) {
                if(p.attachmentId!=0 || p.page!=0 || !"application/json".equals(p.mediaType)) throw new Damaged();
                hasReview=true;
            } else if(hasReview) throw new Damaged();
            else if("original".equals(p.kind)) {
                var file=remaining.remove(p.attachmentId);
                if(file==null || p.page!=0 || !Objects.equals(file.get("name"),p.name)
                    || !Integer.toString(p.size).equals(String.valueOf(file.get("size")))) throw new Damaged();
                originals.add(p.attachmentId);
            } else if(!"page".equals(p.kind) || !originals.contains(p.attachmentId)
                    || p.page<1 || p.page>30 || !"image/jpeg".equals(p.mediaType)
                    || !pages.add(p.attachmentId+"/"+p.page)) throw new Damaged();
        }
        if(!hasReview || !remaining.isEmpty()) throw new Damaged();
    }

    // All reads run inside one repeatable read transaction, including the final ZIP stream.
    Seal checked(ClaimAccess.ArchiveKey c) {
        var roots=store.db.query("""
            SELECT a.evidence_version,e.manifest,LOWER(HEX(e.sha256)),e.part_count
            FROM campus_archive a LEFT JOIN campus_archive_evidence e ON e.school_id=a.school_id AND e.revision_id=a.revision_id
            WHERE a.school_id=1 AND a.revision_id=?
            """,(r,n)->new Root(r.getInt(1),r.getBytes(2),r.getString(3),r.getInt(4)),c.id());
        if(roots.size()!=1) throw new Damaged();
        var root=roots.getFirst();
        if(root.version==0 && root.raw==null) return null;
        if(root.version!=1 || root.raw==null || !hash(root.raw).equals(root.sha256)) throw new Damaged();
        Manifest m;
        try { m=mapper.readValue(root.raw,Manifest.class); }
        catch(tools.jackson.core.JacksonException bad) { throw new Damaged(); }
        var rows=store.db.query("""
            SELECT part_no,OCTET_LENGTH(payload),LOWER(HEX(sha256)),SHA2(payload,256)
            FROM campus_archive_part WHERE school_id=1 AND revision_id=? ORDER BY part_no
            """,(r,n)->new Stored(r.getInt(1),r.getInt(2),r.getString(3),r.getString(4)),c.id());
        if(root.count!=rows.size()) throw new Damaged();
        verify(m,c,rows);
        return new Seal(root.raw,root.sha256,m);
    }

    byte[] bytes(Manifest m,Part p) {
        var data=store.db.queryForObject("SELECT payload FROM campus_archive_part WHERE school_id=1 AND revision_id=? AND part_no=?",
            byte[].class,m.revisionId,p.no);
        if(data==null || !hash(data).equals(p.sha256)) throw new Damaged();
        return data;
    }
    byte[] reviews(Manifest m) {
        var pieces=m.parts.stream().filter(p->"reviews".equals(p.kind)).toList();
        if(pieces.size()==1)return bytes(m,pieces.getFirst());
        var out=new byte[Math.toIntExact(pieces.stream().mapToLong(Part::size).sum())];
        int offset=0;
        for(var p:pieces) {
            System.arraycopy(bytes(m,p),0,out,offset,p.size);
            offset+=p.size;
        }
        return out;
    }

    // Connector/J normally buffers every row, even when iterating a ResultSet. Request
    // row streaming explicitly. Do not issue any other query until this cursor closes.
    void writeFiles(Manifest m,ArchivePackage zip) throws IOException {
        int count=0;
        while(count<m.parts.size() && !"reviews".equals(m.parts.get(count).kind))count++;
        if(count==0)return;
        final int last=count;
        try {
            store.db.execute((ConnectionCallback<Void>)connection->{
                try(var ps=connection.prepareStatement("""
                    SELECT part_no,payload FROM campus_archive_part
                    WHERE school_id=1 AND revision_id=? AND part_no<=? ORDER BY part_no
                    """,ResultSet.TYPE_FORWARD_ONLY,ResultSet.CONCUR_READ_ONLY)) {
                    ps.setLong(1,m.revisionId);
                    ps.setInt(2,last);
                    ps.setFetchSize(Integer.MIN_VALUE);
                    try(var rs=ps.executeQuery()) {
                        for(int i=0;i<last;i++) {
                            if(!rs.next() || rs.getInt(1)!=i+1)throw new Damaged();
                            try(var input=rs.getBinaryStream(2)) {
                                zip.putFile(m.parts.get(i),input);
                            } catch(IOException error) {
                                throw new UncheckedIOException(error);
                            }
                        }
                        if(rs.next())throw new Damaged();
                    }
                }
                return null;
            });
        } catch(UncheckedIOException error) {
            throw error.getCause();
        }
    }
}
