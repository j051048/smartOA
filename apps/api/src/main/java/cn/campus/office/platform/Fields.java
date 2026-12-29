package cn.campus.office.platform;

import java.util.*;
import static cn.campus.office.platform.OfficeError.invalid;

/** JSON objects are validated before use. Money and identities are never coerced. */
record Fields(Map<String,Object> data) {
    Fields {
        if (data == null) throw invalid("请输入完整信息");
    }
    Fields only(String... keys) {
        if (!Set.of(keys).containsAll(data.keySet())) throw invalid("请求包含未允许的字段");
        return this;
    }
    String text(String key,int max) { return text(key,max,true); }
    String text(String key,int max,boolean required) {
        Object value = data.get(key);
        if (value == null && !required) return "";
        if (!(value instanceof String text) || text.indexOf(0)>=0 || text.strip().codePointCount(0,text.strip().length())>max
            || (required && text.isBlank())) throw invalid("请核对必填项及字数限制");
        return text.strip();
    }
    String password(String key) {
        if (!(data.get(key) instanceof String value) || value.isBlank() || value.length()>128
            || value.getBytes(java.nio.charset.StandardCharsets.UTF_8).length>72)
            throw invalid("请填写密码");
        return value;
    }
    String code(String key) {
        String value=text(key,32);
        if (!value.matches("[a-zA-Z0-9_-]{3,32}")) throw invalid("编号或工号须为 3 至 32 位字母、数字、短横线或下划线");
        return value;
    }
    static long positive(Object value) {
        if ((value instanceof Integer || value instanceof Long) && ((Number)value).longValue()>0)
            return ((Number)value).longValue();
        throw invalid("编号或金额须为正整数");
    }
    long id(String key) { return positive(data.get(key)); }
    boolean flag(String key) {
        if (data.get(key) instanceof Boolean b) return b;
        throw invalid("请指定启用状态");
    }
    List<?> list(String key, int max) {
        if (data.get(key) instanceof List<?> items && !items.isEmpty() && items.size()<=max) return items;
        throw invalid("请检查所选项目的数量");
    }
}
