package cn.campus.office.platform;

import java.io.*;
import java.math.BigDecimal;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.zip.*;
import org.springframework.web.util.HtmlUtils;
import static java.nio.charset.StandardCharsets.UTF_8;

/** A portable, script-free view. No uploaded names are used as file paths, markup or CSS. */
final class ArchivePackage implements Closeable {
    private final ZipOutputStream out;
    private final StringBuilder sums=new StringBuilder();
    private final byte[] buffer=new byte[64*1024];
    private final MessageDigest digest;
    ArchivePackage(OutputStream output) {
        try { digest=MessageDigest.getInstance("SHA-256"); }
        catch(NoSuchAlgorithmException unavailable) { throw new IllegalStateException(unavailable); }
        out=new ZipOutputStream(new BufferedOutputStream(output,64*1024),UTF_8);
    }
    void put(String path,byte[] data) throws IOException {
        out.setLevel(Deflater.DEFAULT_COMPRESSION);
        out.putNextEntry(new ZipEntry(path));
        out.write(data);
        out.closeEntry();
        sums.append(ArchiveEvidence.hash(data)).append("  ").append(path).append('\n');
    }
    /** Preflight has checked the whole archive. Independently verify the bytes we actually stream. */
    void putFile(ArchiveEvidence.Part part,InputStream input) throws IOException {
        if(input==null)throw new ArchiveEvidence.Damaged();
        String name=path(part);
        // JPEG and PNG data are compressed already. Keep DEFLATED for streamable ZIP entries.
        out.setLevel(part.mediaType().startsWith("image/")?Deflater.NO_COMPRESSION:Deflater.BEST_SPEED);
        out.putNextEntry(new ZipEntry(name));
        digest.reset();
        int remaining=part.size();
        while(remaining>0) {
            int count=input.read(buffer,0,Math.min(remaining,buffer.length));
            if(count<=0)throw new ArchiveEvidence.Damaged();
            digest.update(buffer,0,count);
            out.write(buffer,0,count);
            remaining-=count;
        }
        if(input.read()!=-1 || !HexFormat.of().formatHex(digest.digest()).equals(part.sha256()))
            throw new ArchiveEvidence.Damaged();
        out.closeEntry();
        sums.append(part.sha256()).append("  ").append(name).append('\n');
    }
    void finish() throws IOException {
        put("SHA256SUMS.txt",sums.toString().getBytes(UTF_8));
        out.finish();
    }
    public void close() throws IOException { out.close(); }
    static String ext(String type) {
        return switch(type) {
            case "image/jpeg" -> "jpg";
            case "image/png" -> "png";
            case "application/pdf" -> "pdf";
            default -> throw new ArchiveEvidence.Damaged();
        };
    }
    static String path(ArchiveEvidence.Part p) {
        if("page".equals(p.kind())) return "pages/"+p.attachmentId()+"-"+p.page()+".jpg";
        return "originals/"+p.attachmentId()+"."+ext(p.mediaType());
    }
    static String path(ArchiveTrace.File file) { return "linked/"+file.id()+"."+ext(file.mediaType()); }
    private static String h(Object value) { return HtmlUtils.htmlEscape(Objects.toString(value,""),"UTF-8"); }
    private static String field(Map<?,?> m,String key) { return h(m.get(key)); }
    private static Map<?,?> obj(Object o) { return o instanceof Map<?,?> map?map:Map.of(); }
    private static List<?> list(Object o) { return o instanceof List<?> items?items:List.of(); }
    private static String money(Object value) { return BigDecimal.valueOf(((Number)value).longValue(),2).toPlainString(); }
    private static String time(Map<?,?> row,String key) {
        try {
            return java.time.Instant.parse(Objects.toString(row.get(key),"")).atZone(java.time.ZoneId.of("Asia/Shanghai"))
                .format(java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss"));
        } catch(java.time.DateTimeException ex) { return field(row,key); }
    }
    private static String decision(Object value) {
        return switch(Objects.toString(value,"")) {
            case "approved" -> "同意"; case "rejected" -> "退回"; case "verified" -> "已核实";
            case "manual" -> "已按原件核验"; case "explained" -> "差异已查明";
            case "confirmed" -> "确认"; case "corrected" -> "纠正"; case "dismissed" -> "排除误报";
            case "escalated" -> "已移交后续处理"; case "followed" -> "已跟进";
            case "paid" -> "已付款"; case "posted" -> "已入账"; case "reversing" -> "冲正待审"; case "reversed" -> "已冲正";
            case "pending" -> "待审批"; case "ready" -> "待登记"; case "failed" -> "付款失败";
            case "advance" -> "预借款"; case "offset" -> "抵扣借款"; case "supplement" -> "补付"; case "refund" -> "余款归还";
            case "closed" -> "已结清"; case "posting" -> "待入账";
            default -> h(value);
        };
    }
    static byte[] index(ArchiveEvidence.Seal seal,Map<String,Object> review,ArchiveLinks.Appendix appendix) {
        var m=seal.manifest();
        var c=m.claim();
        var html=new StringBuilder("""
            <!doctype html><html lang="zh-CN"><meta charset="UTF-8">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'">
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <title>报账电子档案</title><style>
            body{font:16px/1.7 system-ui,sans-serif;max-width:940px;margin:2em auto;padding:0 1em;color:#19353a;overflow-wrap:anywhere}
            a,h2{color:#076557}h2{border-bottom:1px solid #aaccc5}small{color:#52676d}
            figure{position:relative;margin:0}img{display:block;width:100%}article,li{break-inside:avoid}
            i{position:absolute;outline:2px solid #087960;background:#0995771a}i.high{outline-color:#c53422;background:#c5342222}
            i.medium{outline-color:#b57202;background:#b5720222}i:hover{outline-width:4px}
            @media print{body{font-size:11pt}article{break-before:page}*{print-color-adjust:exact}}
            </style><body>
            """);
        html.append("<small>").append(h(m.school())).append(" · ").append(h(m.archiveNo())).append(" · 终审快照 V1</small><h1>")
            .append(field(c,"title")).append("</h1><p>").append(field(c,"claimNo")).append(" · ").append(field(c,"unitName"))
            .append(" · ").append(field(c,"submitterName")).append(" · ¥").append(money(c.get("amountCents")))
            .append("</p><p>").append(field(c,"description")).append("</p><p>").append(field(c,"policyName"))
            .append(" V").append(field(c,"ruleVersion")).append(" · 归档于 ").append(time(c,"archivedAt")).append("（北京时间）")
            .append("</p><small>清单 SHA-256　").append(seal.sha256()).append("</small>")
            .append("<h2>审批记录</h2><ol>");
        for(Object item:list(c.get("records"))) {
            var r=obj(item);
            html.append("<li>第 ").append(field(r,"revision")).append(" 版 · 第 ").append(field(r,"stage")).append(" 级　")
                .append(field(r,"actorName")).append("　").append(decision(r.get("decision"))).append("　")
                .append(field(r,"opinion")).append("　").append(time(r,"decidedAt")).append("</li>");
        }
        html.append("</ol><h2>人工复核</h2>");
        var history=list(obj(review.get("clearance")).get("history"));
        if(history.isEmpty()) html.append("<p>归档时无逐项财务风险处置记录。</p>");
        for(Object item:history) {
            var r=obj(item);
            html.append("<p>").append(field(obj(r.get("item")),"title")).append(" · ").append(field(r,"actor"))
                .append(" · ").append(decision(r.get("decision"))).append("　").append(field(r,"note"))
                .append("　").append(time(r,"createdAt")).append("</p>");
        }
        for(Object item:list(obj(review.get("contracts")).get("documents"))) {
            var doc=obj(item);
            var r=obj(doc.get("review"));
            if(r.isEmpty()) continue;
            html.append("<h3>合同复核 · ").append(field(doc,"name")).append("</h3><p>").append(field(r,"reviewer"))
                .append("　").append(time(r,"reviewedAt")).append("　").append(field(r,"summary")).append("</p><ul>");
            var titles=new HashMap<String,String>();
            for(Object entry:list(obj(doc.get("analysis")).get("findings")))
                titles.put(field(obj(entry),"code"),field(obj(entry),"title"));
            for(Object entry:list(r.get("decisions"))) {
                var row=obj(entry);
                var key=field(row,"code");
                html.append("<li>").append(titles.getOrDefault(key,key)).append(" · ").append(decision(row.get("decision")))
                    .append("　").append(field(row,"note")).append("</li>");
            }
            html.append("</ul>");
        }
        for(Object item:list(obj(review.get("review")).get("history"))) {
            var r=obj(item);
            html.append("<h3>票据修正 · 原件 ").append(field(r,"attachmentId")).append("</h3><p>").append(field(r,"actor"))
                .append("　").append(time(r,"createdAt")).append("　").append(field(r,"reason")).append("</p><ul>");
            for(Object change:list(r.get("changes"))) {
                var row=obj(change);
                String label=switch(field(row,"field")) {
                    case "buyer" -> "购买方"; case "seller" -> "销售方"; case "number" -> "发票号码";
                    case "date" -> "日期"; case "totalCents" -> "合计金额（分）"; default -> field(row,"field");
                };
                html.append("<li>").append(label).append("　").append(field(row,"before")).append(" → ")
                    .append(field(row,"after")).append("</li>");
            }
            html.append("</ul>");
        }
        html.append("<h2>原始材料</h2><p>保留完整目录结构。识别原文、制度、修改历史和标注坐标见 reviews.json。</p>");
        for(var p:m.parts()) if("original".equals(p.kind()))
            html.append("<p><a href=\"").append(path(p)).append("\">").append(h(p.name())).append("</a>　")
                .append(p.size()).append(" 字节</p>");
        if(!list(review.get("missingPages")).isEmpty()) html.append("<p>部分预览页归档时不可用，请对照原件核查。</p>");
        html.append("<h2>付款与补充复核</h2><p>截至 ").append(h(appendix.asOf())).append("，以下为独立附录。</p>");
        settlement(html,appendix);
        if(appendix.payments().isEmpty() && appendix.travel()==null) html.append("<p>暂无关联付款。</p>");
        for(var p:appendix.payments()) {
            html.append("<p>").append(h(p.batchNo())).append(" · ¥").append(money(p.amountCents())).append("　")
                .append(h(p.paidOn())).append("　").append(h(p.bankRef())).append("　").append(decision(p.state()))
                .append(p.hasReceipt()?"　回单见 receipts/"+p.itemId()+".*":"").append("</p>");
            if(!p.reverseReason().isBlank()) html.append("<p>冲正　").append(h(p.reverseOn())).append("　")
                .append(h(p.reverseRef())).append("　").append(h(p.reverseReason())).append("</p>");
            for(var v:p.vouchers()) html.append("<p>").append(v.direction()>0?"入账":"冲正原凭证 "+h(v.originalNo())).append("　")
                .append(h(v.voucherNo())).append("　").append(h(v.entryDate())).append("　¥").append(money(v.amountCents()))
                .append("　借 ").append(h(v.debitCode())).append("　贷 ").append(h(v.creditCode())).append("　").append(h(v.actorName())).append("</p>");
            for(var e:p.events()) html.append("<p>").append(h(e.createdAt())).append("　").append(h(e.action())).append("　")
                .append(h(e.actorName())).append("　").append(h(e.note())).append("</p>");
        }
        for(var r:appendix.followups()) html.append("<p>").append(h(r.title())).append(" · ").append(h(r.actor())).append(" · ")
            .append(decision(r.decision())).append("　").append(h(r.note())).append("　").append(h(r.createdAt())).append("</p>");
        for(var p:m.parts()) if("page".equals(p.kind())) page(html,p,list(review.get("marks")));
        return html.append("</body></html>").toString().getBytes(UTF_8);
    }
    private static String link(ArchiveTrace.File file) {
        return file==null?"":"　<a href=\""+path(file)+"\">"+h(file.name())+"</a>";
    }
    private static void settlement(StringBuilder html,ArchiveLinks.Appendix appendix) {
        var t=appendix.travel();
        if(t!=null) {
            html.append("<h3>差旅结算　").append(h(t.no())).append("　").append(decision(t.state())).append("</h3><p>预借 ¥")
                .append(money(t.advanceCents())).append("　抵扣 ¥").append(money(t.offsetCents())).append("　应补付 ¥")
                .append(money(t.supplementCents())).append("　应归还 ¥").append(money(t.refundCents()))
                .append("　已确认净付 ¥").append(money(t.netPaidCents())).append("</p>");
            if(!t.proof())html.append("<p>流水及回单仅原业务授权人员可见。</p>");
            for(var m:t.money())html.append("<p>").append(decision(m.kind())).append("　¥").append(money(m.amountCents()))
                .append("　").append(h(m.date())).append("　").append(h(m.actor())).append("　").append(decision(m.state()))
                .append("　").append(h(m.reference())).append(link(m.file())).append("</p>");
            for(var v:t.entries())html.append("<p>").append(decision(v.kind())).append("　").append(h(v.no())).append("　")
                .append(h(v.date())).append("　¥").append(money(v.amountCents())).append("　借 ").append(h(v.debit()))
                .append("　贷 ").append(h(v.credit())).append("　").append(h(v.actor())).append("</p>");
        }
        var p=appendix.purchase();
        if(p!=null) {
            html.append("<h3>采购核销　").append(h(p.no())).append("</h3><p>蓝票 ").append(h(p.invoiceNo()))
                .append("　原额 ¥").append(money(p.grossCents())).append("　原票余额 ¥").append(money(p.remainingBlueCents())).append("</p>");
            for(var a:p.allocations())html.append("<p>").append(h(a.batchNo())).append("　分摊 ¥").append(money(a.amountCents()))
                .append("　核销 ¥").append(money(a.appliedCents())).append("</p>");
            if(!p.proof())html.append("<p>红票、换票及审核意见仅原业务授权人员可见。</p>");
            for(var c:p.credits()) {
                html.append("<p>").append(c.exchange()?"等额换票":"红字冲销").append("　¥").append(money(c.amountCents()))
                    .append("　").append(h(c.reviewedAt())).append("　").append(h(c.reviewer())).append("　").append(h(c.opinion()))
                    .append("　").append(h(c.redNo())).append(link(c.red())).append("　").append(h(c.replacementNo())).append(link(c.replacement()));
                for(var a:c.parts())html.append("　").append(h(a.batchNo())).append(" ¥").append(money(a.amountCents()));
                html.append("</p>");
            }
        }
    }
    private static void page(StringBuilder html,ArchiveEvidence.Part p,List<?> docs) {
        html.append("<article><h2>").append(h(p.name())).append(" · 第 ").append(p.page()).append(" 页</h2>")
            .append("<figure><img alt=\"冻结原文页\" src=\"").append(path(p)).append("\">");
        var labels=new LinkedHashSet<String>();
        for(Object doc:docs) {
            if(!Long.toString(p.attachmentId()).equals(field(obj(doc),"id"))) continue;
            for(Object mark:list(obj(doc).get("marks"))) {
                var e=obj(obj(mark).get("e"));
                if(!Integer.toString(p.page()).equals(field(e,"page"))) continue;
                var box=list(e.get("box"));
                if(box.size()!=4) continue;
                double[] v=box.stream().mapToDouble(n->100*((Number)n).doubleValue()).toArray();
                var f=obj(obj(mark).get("finding"));
                String level=field(f,"level"),title=field(f,"title");
                labels.add(title);
                html.append("<i class=\"").append(Set.of("medium","high").contains(level)?level:"low")
                    .append("\" title=\"").append(title).append("\" style=\"left:").append(v[0]).append("%;top:").append(v[1])
                    .append("%;width:").append(v[2]-v[0]).append("%;height:").append(v[3]-v[1]).append("%\"></i>");
            }
        }
        html.append("</figure><small>").append(String.join(" · ",labels)).append("</small></article>");
    }
}
