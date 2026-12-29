package cn.campus.office.platform;

import java.nio.ByteBuffer;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class RiskPoliciesTest {
    private static List<Map<String,Object>> rules() {
        return ContractReview.CODES.stream().map(code->new HashMap<>(Map.<String,Object>of(
            "code",code,"enabled",true,"keywords",List.of(),"level","medium")))
            .collect(java.util.stream.Collectors.toCollection(ArrayList::new));
    }
    private static Map<String,Object> input(Object checks) {
        return new HashMap<>(Map.of("baseVersion",1,"thresholdCents",100001,"paymentDays",7,
            "warrantyMonths",12,"reason","按校内试点要求调整","checks",checks));
    }
    private static void reject(Map<String,Object> map) {
        assertThrows(OfficeError.class,()->RiskPolicies.parse(new Fields(map)));
    }
    @Test void basisCanChangeWithoutChangingTheThreshold() {
        var map=input(rules());
        assertNull(RiskPolicies.parse(new Fields(map)).thresholdBasis());
        for(var basis:RiskPolicies.Basis.values()) {
            map.put("thresholdBasis",basis.name());
            assertEquals(basis,RiskPolicies.parse(new Fields(map)).thresholdBasis());
        }
        for(var bad:Arrays.asList("total","",false,1,null)) {
            map.put("thresholdBasis",bad);
            reject(map);
        }
    }
    @Test void integerLimitsAndStrictPayloads() {
        for(Object bad:List.of(0,-1,1.5,true,"500",100000000000L)) {
            var map=input(rules()); map.put("thresholdCents",bad); reject(map);
        }
        for(var pair:Map.of("warrantyMonths",121,"paymentDays",91,"reason"," ","publishedBy","other").entrySet()) {
            var map=input(rules()); map.put(pair.getKey(),pair.getValue()); reject(map);
        }
        var edge=input(rules()); edge.put("thresholdCents",99999999999L);
        edge.put("paymentDays",90); edge.put("warrantyMonths",120);
        assertEquals(99999999999L,RiskPolicies.parse(new Fields(edge)).thresholdCents());
    }
    @Test void sixRequiredAndAtLeastOneEnabled() {
        var list=rules();
        list.forEach(row->row.put("enabled",false));
        reject(input(list));
        list.getFirst().put("enabled",true);
        list.set(3,list.getFirst());
        reject(input(list));
        reject(input(rules().subList(0,5)));
        list=rules();
        list.getFirst().put("level","low");
        reject(input(list));
    }
    @Test void canonicalOrderAndLiteralUnicodeTerms() {
        var list=rules();
        Collections.reverse(list);
        var last=list.getFirst();
        for(Object invalid:List.of(List.of("甲方","甲 方"),List.of("甲Ａ","甲A"),List.of("字"),List.of("甲\n方"),
                List.of("条".repeat(33)),List.of(12),Collections.nCopies(21,"示例"))) {
            last.put("keywords",invalid); reject(input(list));
        }
        last.put("keywords",List.of("　保修(六个月)　","由[乙方]指定"));
        var rules=RiskPolicies.parse(new Fields(input(list))).contract();
        assertEquals(ContractReview.CODES,rules.checks().stream().map(RiskPolicies.Check::code).toList());
        assertEquals("保修(六个月)",rules.checks().getLast().keywords().getFirst());
    }
    @Test void preservesOriginalBytesWithMultibytePolicy() {
        byte[] config="{\"keywords\":[\"原文\"]}".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        byte[] bytes={-1,0,127,14};
        var buffer=ByteBuffer.wrap(RiskPolicies.frame(config,bytes));
        assertEquals(config.length,buffer.getInt());
        byte[] encoded=new byte[config.length];
        buffer.get(encoded);
        assertArrayEquals(config,encoded);
        byte[] payload=new byte[buffer.remaining()];
        buffer.get(payload);
        assertArrayEquals(bytes,payload);
        assertThrows(OfficeError.class,()->RiskPolicies.frame(new byte[65537],bytes));
    }
}
