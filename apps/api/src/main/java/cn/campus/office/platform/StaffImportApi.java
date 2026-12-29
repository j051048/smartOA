package cn.campus.office.platform;

import java.io.IOException;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;
import org.springframework.context.annotation.Profile;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import cn.campus.office.platform.OfficeSecurity.Ticket;
import cn.campus.office.platform.StaffWorkbook.Input;
import static cn.campus.office.platform.OfficeError.*;
import static java.nio.charset.StandardCharsets.UTF_8;

@RestController
@Profile("local")
@RequestMapping("/api/v1/admin/staff-import")
class StaffImportApi {
    private final OfficeStore store;
    private final TransactionTemplate tx;
    StaffImportApi(OfficeStore store,TransactionTemplate tx) { this.store=store; this.tx=tx; }

    record Unit(long id,String name) {}
    record Row(int row,String username,String name,String unitCode,String unitName,List<String> roles,
               boolean enabled,List<String> errors) {}
    record Preview(int total,int valid,int invalid,String digest,List<Row> rows) {}
    record Result(int created,List<Long> userIds) {}
    private static final Map<String,String> ROLES=Map.of(
        "经办教师","teacher","教师","teacher","部门负责人","department_head","财务人员","finance",
        "分管领导","supervising_leader","校领导","school_leader");

    // A receipt contains neither the upload nor its plaintext passwords. Expose only a random handle.
    private static final class Receipt {
        final long actor;
        final byte[] hash;
        final Map<String,Unit> units;
        final Instant expires=Instant.now().plusSeconds(600);
        Result done;
        Receipt(long actor,byte[] hash,Map<String,Unit> units) {
            this.actor=actor; this.hash=hash; this.units=units;
        }
    }
    private final LinkedHashMap<String,Receipt> receipts=new LinkedHashMap<>();

    private static void admin(Ticket ticket) {
        if(!ticket.user().has("super_admin")) throw forbidden();
    }

    private Map<String,Unit> units() {
        var units=new LinkedHashMap<String,Unit>();
        store.db.query("SELECT code,id,name FROM campus_org_unit WHERE school_id=1 ORDER BY id",
            rs->{ units.put(rs.getString(1),new Unit(rs.getLong(2),rs.getString(3))); });
        return units;
    }

    @GetMapping("/template")
    public ResponseEntity<byte[]> template(@AuthenticationPrincipal Ticket ticket) {
        admin(ticket);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
            .header(HttpHeaders.CONTENT_DISPOSITION,"attachment; filename=\"staff-import.xlsx\"")
            .contentType(MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
            .body(StaffWorkbook.template(units()));
    }

    private static byte[] upload(MultipartFile file) {
        if(file.getSize()>5*1024*1024) throw new OfficeError(413,"导入文件不得超过 5 MB");
        if(file.isEmpty() || !Objects.toString(file.getOriginalFilename(),"").toLowerCase(Locale.ROOT).endsWith(".xlsx"))
            throw invalid("请选择 .xlsx 格式的教职工导入文件");
        try { return file.getBytes(); }
        catch(IOException ex) { throw invalid("文件读取失败，请重新上传"); }
    }

    @PostMapping(value="/preview",consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    public Preview preview(@AuthenticationPrincipal Ticket ticket,@RequestParam("file") MultipartFile file) {
        admin(ticket);
        var bytes=upload(file);
        var inputs=StaffWorkbook.read(bytes);
        var units=units();
        var rows=validate(inputs,units,existing(inputs));
        int invalid=(int)rows.stream().filter(r->!r.errors().isEmpty()).count();
        String digest="";
        if(invalid==0) {
            var selected=new HashMap<String,Unit>();
            for(var row:rows) selected.put(row.unitCode(),units.get(row.unitCode()));
            digest=store.randomString(32);
            var receipt=new Receipt(ticket.user().id(),OfficeStore.digest(bytes),selected);
            synchronized(receipts) {
                var now=Instant.now();
                receipts.values().removeIf(r->!r.expires.isAfter(now));
                if(receipts.size()>=128) receipts.pollFirstEntry();
                receipts.put(digest,receipt);
            }
        }
        return new Preview(rows.size(),rows.size()-invalid,invalid,digest,rows);
    }

    @PostMapping(value="/confirm",consumes=MediaType.MULTIPART_FORM_DATA_VALUE)
    public Result confirm(@AuthenticationPrincipal Ticket ticket,@RequestParam("file") MultipartFile file,
                          @RequestParam("digest") String digest) {
        admin(ticket);
        Receipt receipt;
        synchronized(receipts) { receipt=receipts.get(digest); }
        if(receipt==null || receipt.actor!=ticket.user().id() || !receipt.expires.isAfter(Instant.now()))
            throw conflict("导入预检已失效，请重新预检");
        var bytes=upload(file);
        if(!MessageDigest.isEqual(receipt.hash,OfficeStore.digest(bytes))) throw conflict("文件已变化，请重新预检");
        synchronized(receipt) {
            if(receipt.done!=null) return receipt.done;
            var inputs=StaffWorkbook.read(bytes);
            // BCrypt for a full class takes seconds. Keep other departments' approvals moving
            // while computing hashes, then revalidate everything under the directory lock.
            var hashes=inputs.stream().map(input->store.hashPassword(input.cells()[4])).toList();
            // Publish the result only after commit. Identical retries return exactly the committed IDs.
            receipt.done=tx.execute(status->{
                var actor=store.writing(ticket.token(),true);
                if(actor.id()!=receipt.actor || !actor.has("super_admin")) throw forbidden();
                var units=units();
                var rows=validate(inputs,units,existing(inputs));
                if(!units.entrySet().containsAll(receipt.units.entrySet()) || rows.stream().anyMatch(r->!r.errors().isEmpty()))
                    throw conflict("部门或工号已变化，本批未导入，请重新预检");
                var ids=new ArrayList<Long>();
                for(int i=0;i<rows.size();i++) {
                    var row=rows.get(i);
                    ids.add(store.createWithHash(row.username(),row.name(),units.get(row.unitCode()).id(),row.roles(),
                        row.enabled(),hashes.get(i)));
                }
                store.auditBatch(actor.id(),"staff_import",ids);
                ApprovalRouting.record(store,actor,"人员导入","新增 "+ids.size()+" 人，涉及 "+receipt.units.size()+" 个部门",
                    "Excel 预检通过并确认","staff",ids.getFirst());
                return new Result(ids.size(),List.copyOf(ids));
            });
            return receipt.done;
        }
    }

    private Set<String> existing(List<Input> inputs) {
        var names=inputs.stream().map(row->row.cells()[0].strip())
            .filter(s->s.matches("[a-zA-Z0-9_-]{3,32}")).distinct().toArray();
        if(names.length==0) return Set.of();
        var placeholders=String.join(",",Collections.nCopies(names.length,"?"));
        return new HashSet<>(store.db.queryForList("SELECT staff_code FROM campus_user WHERE school_id=1 AND staff_code IN ("
            +placeholders+")",String.class,names));
    }

    static List<Row> validate(List<Input> inputs,Map<String,Unit> units,Set<String> existing) {
        var counts=new HashMap<String,Integer>();
        for(var input:inputs) counts.merge(input.cells()[0].strip(),1,Integer::sum);
        var rows=new ArrayList<Row>();
        for(var input:inputs) {
            var cells=input.cells();
            var errors=new ArrayList<String>();
            String username=cells[0].strip(),name=cells[1].strip(),code=cells[2].strip(),password=cells[4];
            var fields=new Fields(Map.of("username",username,"name",name));
            try { fields.code("username"); }
            catch(OfficeError ex) { errors.add(ex.getMessage()); }
            if(!username.isEmpty() && counts.get(username)>1) errors.add("工号在表内重复");
            if(existing.contains(username)) errors.add("工号已存在");
            try { fields.text("name",60); }
            catch(OfficeError ex) { errors.add("姓名必填，最多 60 字"); }
            var unit=units.get(code);
            if(unit==null) errors.add("部门编码不存在，请核对部门表");
            var roles=new ArrayList<String>();
            for(var raw:cells[3].split("[,，、;；]",-1)) {
                var role=ROLES.getOrDefault(raw.strip(),raw.strip());
                if(!ROLES.containsValue(role)) {
                    errors.add("仅可导入经办教师、部门负责人、财务人员、分管领导、校领导");
                    roles.clear();
                    break;
                }
                roles.add(role);
            }
            if(!roles.isEmpty()) {
                try { DirectoryApi.validateRoles(roles); }
                catch(OfficeError ex) { errors.add(ex.getMessage()); }
            }
            int length=password.codePointCount(0,password.length());
            if(password.isBlank() || length<10 || length>64 || password.getBytes(UTF_8).length>72)
                errors.add("初始密码需 10 至 64 位，不超过 72 字节");
            else if(password.equalsIgnoreCase(username) || password.codePoints().allMatch(Character::isDigit)
                || password.codePoints().distinct().count()<2)
                errors.add("初始密码过弱，不能使用工号、纯数字或同一字符");
            boolean enabled=switch(cells[5].strip()) {
                case "是","启用","1" -> true;
                case "否","停用","0" -> false;
                default -> { errors.add("启用列请填是或否"); yield false; }
            };
            rows.add(new Row(input.row(),username,name,code,unit==null?"":unit.name(),
                List.copyOf(roles),enabled,List.copyOf(errors)));
        }
        return List.copyOf(rows);
    }
}
