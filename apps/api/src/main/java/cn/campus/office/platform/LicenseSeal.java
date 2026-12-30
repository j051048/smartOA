package cn.campus.office.platform;

import java.nio.file.*;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;
import static java.nio.charset.StandardCharsets.*;
import static cn.campus.office.platform.OfficeError.*;

@Component @Profile("local")
class LicenseSeal {
    private final PublicKey key;
    private final ObjectMapper mapper;
    LicenseSeal(ObjectMapper mapper,@Value("${CAMPUS_LICENSE_PUBLIC_KEY_FILE:}") String path) {
        this.mapper=mapper;
        key=load(path);
    }
    // An absent or damaged trust anchor leaves ordinary office services available; no imports.
    private static PublicKey load(String path) {
        try {
            if(path.isBlank())return null;
            var file=Path.of(path);
            if(!file.isAbsolute() || !Files.isRegularFile(file) || Files.size(file)>4096)return null;
            var pem=Files.readString(file,US_ASCII).strip();
            if(!pem.startsWith("-----BEGIN PUBLIC KEY-----") || !pem.endsWith("-----END PUBLIC KEY-----"))return null;
            var bytes=Base64.getDecoder().decode(pem.replace("-----BEGIN PUBLIC KEY-----","")
                .replace("-----END PUBLIC KEY-----","").replaceAll("\\s",""));
            return KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(bytes));
        } catch(Exception ex){return null;}
    }
    boolean configured(){return key!=null;}
    record Payload(String kind,String serial,String schoolCode,String contract,String plan,String priceVersion,String month,
                   String baseSerial,String orderNo,String paymentRef,long amount,long amountCents,SchoolPoints.Prices rates) {}
    private static byte[] decode(String text){
        byte[] bytes=Base64.getUrlDecoder().decode(text);
        if(!Base64.getUrlEncoder().withoutPadding().encodeToString(bytes).equals(text))throw new IllegalArgumentException();
        return bytes;
    }
    private static String value(Fields f,String key,int size) {
        String s=f.text(key,size);
        if(!s.equals(f.data().get(key)) || s.matches("(?s).*\\p{C}.*"))throw invalid("授权字段无效");
        return s;
    }
    private static String code(Fields f,String key,boolean empty) {
        if(empty && "".equals(f.data().get(key)))return "";
        var v=value(f,key,64);
        if(empty || !v.matches("[A-Za-z0-9_-]{3,64}"))throw invalid("授权编号不正确");
        return v;
    }
    private static long number(Fields f,String k,long max) {
        var n=f.data().get(k);
        if((n instanceof Integer || n instanceof Long) && ((Number)n).longValue()>=0 && ((Number)n).longValue()<=max)
            return ((Number)n).longValue();
        throw invalid("请核对授权数量和单价");
    }
    @SuppressWarnings("unchecked")
    Payload verify(String text) {
        if(!configured())throw conflict("未配置有效的公司验签公钥，请联系运维人员");
        if(text.getBytes(UTF_8).length>16384)throw invalid("授权文件不能超过 16 KiB");
        try {
            var env=new Fields(mapper.readValue(text,Map.class)).only("payload","signature");
            var encoded=value(env,"payload",15000);
            var sig=Signature.getInstance("Ed25519");
            sig.initVerify(key);
            sig.update(("CAMPUS-LICENSE-V1\n"+encoded).getBytes(US_ASCII));
            if(!sig.verify(decode(value(env,"signature",100))))throw invalid("文件签名与公司公钥不匹配");
            var f=new Fields(mapper.readValue(decode(encoded),Map.class)).only("kind","serial","schoolCode","contract","plan",
                "priceVersion","month","baseSerial","orderNo","paymentRef","amount","amountCents","inputPrice","outputPrice",
                "guide","invoice","receipt","contractPrice");
            var kind=f.text("kind",8);
            boolean plan=kind.equals("plan");
            long amount=number(f,"amount",100_000_000),cents=number(f,"amountCents",100_000_000);
            if(!plan && !kind.equals("credit") || amount<1 || plan!=(cents==0))throw invalid("授权类型或金额有误");
            return new Payload(kind,code(f,"serial",false),value(f,"schoolCode",32),value(f,"contract",64),value(f,"plan",80),
                value(f,"priceVersion",64),value(f,"month",7),code(f,"baseSerial",plan),code(f,"orderNo",plan),
                code(f,"paymentRef",plan),amount,cents,new SchoolPoints.Prices(number(f,"inputPrice",1000000),
                    number(f,"outputPrice",1000000),number(f,"guide",1000000),number(f,"invoice",1000000),
                    number(f,"receipt",1000000),number(f,"contractPrice",1000000)));
        } catch(OfficeError e){throw e;}
          catch(Exception e){throw invalid("授权文件格式或签名不正确，请核对签发文件");}
    }
}
