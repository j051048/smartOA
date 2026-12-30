package cn.campus.office.platform;

import java.util.*;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

final class Routing {
    private Routing() {}

    // At most four distinct people are needed. Keeping four candidates per step
    // bounds the search even when many staff share a role.
    static List<Account> assign(Account owner,List<Account> staff) {
        return assign(owner,staff,Collections.nCopies(4,null));
    }
    static boolean qualified(Account person,int stage,long unit) {
        return person.enabled() && (stage==3 ? person.has("supervising_leader") : person.eligible(stage,unit));
    }
    static List<Account> assign(Account owner,List<Account> staff,List<Long> fixed) {
        return assign(owner,staff,fixed,List.of(1,2,3,4),Set.of());
    }
    static List<Account> assign(Account owner,List<Account> staff,List<Long> fixed,List<Integer> stages,Set<Long> reserved) {
        var options=new ArrayList<List<Account>>();
        for(int step:stages) {
            Long id=fixed.get(step-1);
            var available=staff.stream().filter(a->a.id()!=owner.id() && !reserved.contains(a.id()) && (id==null
                ? a.enabled() && a.eligible(step,owner.unitId()) : a.id()==id && qualified(a,step,owner.unitId())))
                .limit(stages.size()).toList();
            if(available.isEmpty()) throw conflict("审批岗位未配置或存在自审，请联系管理员核对第 "+step+" 级审批人及会签安排");
            options.add(available);
        }
        var result=new ArrayList<Account>();
        if(!select(options,result)) throw conflict("同一张报账单的各审批人不能重复，请联系管理员");
        return result;
    }
    private static boolean select(List<List<Account>> options,List<Account> selected) {
        if(selected.size()==options.size()) return true;
        for(var person:options.get(selected.size())) {
            if(selected.stream().anyMatch(p->p.id()==person.id())) continue;
            selected.add(person);
            if(select(options,selected)) return true;
            selected.removeLast();
        }
        return false;
    }
}
