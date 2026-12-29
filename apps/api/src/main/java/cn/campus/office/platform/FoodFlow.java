package cn.campus.office.platform;

import java.time.Instant;
import java.util.*;
import cn.campus.office.platform.OfficeStore.Account;
import static cn.campus.office.platform.OfficeError.*;

// A duty is scoped to one hall. Ordinary office permissions never imply a food duty.
record FoodFlow(long owner,long inspector,long worker,String state,Instant due,boolean reminded,
                long originalWorker,Set<Long> contributors) {
    FoodFlow(long owner,long inspector,long worker,String state,Instant due,boolean reminded) {
        this(owner,inspector,worker,state,due,reminded,worker,Set.of());
    }
    static boolean member(Account a) {
        return a.enabled() && !a.has("super_admin") && !a.repairWorker()
            && (a.has("administrator") || AnnouncementRules.eligible(a));
    }
    boolean overdue(Instant now) { return due!=null && !now.isBefore(due); }
    boolean independent(long user) {
        return user!=owner && user!=inspector && user!=worker && user!=originalWorker && !contributors.contains(user);
    }
    boolean responsible(long user,String duty) {
        return switch(state) {
            case "triage" -> "inspect".equals(duty);
            case "rectify" -> "fix".equals(duty) && worker==user;
            case "verify" -> "review".equals(duty) && independent(user);
            default -> false;
        };
    }
    boolean full(long user,String duty) {
        return switch(duty) {
            case "inspect" -> true;
            case "fix" -> worker==user;
            case "review" -> independent(user) && ("verify".equals(state) || "done".equals(state));
            default -> false;
        };
    }
    boolean visible(long user,String duty) {
        return user==owner || full(user,duty) || ("lead".equals(duty) && !"recorded".equals(state));
    }
    List<String> actions(long user,String duty,Instant now) {
        if(responsible(user,duty)) return switch(state) {
            case "triage" -> List.of("assign");
            case "rectify" -> List.of("fix");
            case "verify" -> List.of("reject","pass");
            default -> List.of();
        };
        if(!reminded && overdue(now) && ("lead".equals(duty) || "inspect".equals(duty))) return List.of("remind");
        return List.of();
    }

    static List<Long> photos(Fields f,boolean optional) {
        if(!(f.data().get("attachmentIds") instanceof List<?> files) || files.size()>4 || (!optional && files.isEmpty()))
            throw invalid(optional?"最多上传四张现场照片":"请上传 1 至 4 张整改佐证照片");
        return AnnouncementRules.ids(f,"attachmentIds",optional);
    }
    record Create(String requestId,long hall,String kind,String category,String description,boolean abnormal,List<Long> files) {
        String initial() { return "feedback".equals(kind)?"triage":abnormal?"rectify":"recorded"; }
        static Create parse(Map<String,Object> body) {
            var f=new Fields(body).only("requestId","hallId","kind","category","description","attachmentIds","abnormal");
            var kind=f.text("kind",16);
            var allowed=switch(kind) {
                case "feedback" -> Set.of("就餐环境","菜品反馈","服务建议","设备设施");
                case "inspection" -> Set.of("消毒记录","食品留样","快检台账","就餐环境","设备设施");
                default -> throw invalid("请选择反馈或自查");
            };
            String category=f.text("category",40);
            if(!allowed.contains(category)) throw invalid("请核对反馈类别或自查项目");
            if(kind.equals("feedback") && body.containsKey("abnormal")) throw invalid("反馈无需填写自查结果");
            return new Create(AnnouncementRules.requestId(f),f.id("hallId"),kind,category,f.text("description",500),
                kind.equals("inspection") && f.flag("abnormal"),photos(f,true));
        }
    }
    record Action(long version,String action,String note,long worker,int hours,List<Long> files,String reply) {
        static Action parse(Map<String,Object> body) {
            var f=new Fields(body);
            String action=f.text("action",12);
            long worker=0, hours=24;
            String reply="";
            List<Long> files=List.of();
            switch(action) {
                case "assign" -> {
                    f.only("version","action","note","workerId","hours");
                    worker=f.id("workerId"); hours=f.id("hours");
                    if(hours>168) throw invalid("整改时限为 1 至 168 小时");
                }
                case "fix" -> {
                    f.only("version","action","note","attachmentIds");
                    files=photos(f,false);
                }
                case "pass" -> {
                    f.only("version","action","note","reply");
                    reply=f.text("reply",200);
                }
                case "reject" -> f.only("version","action","note");
                case "remind" -> f.only("version","action");
                default -> throw invalid("请核对办理类型");
            }
            return new Action(f.id("version"),action,action.equals("remind")?"":f.text("note",500),worker,(int)hours,files,reply);
        }
    }
}
