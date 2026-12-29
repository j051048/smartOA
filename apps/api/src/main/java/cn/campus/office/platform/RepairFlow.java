package cn.campus.office.platform;

import java.util.*;
import static cn.campus.office.platform.OfficeError.*;

// The server uses the same predicates for the actions, workbench and state changes.
record RepairFlow(String state, String prior, int quote, long amount, boolean assigned) {
    enum Role { DISPATCH, OWNER, HEAD, WORKER }
    private static final Set<String> OPEN=Set.of("assigned","checking","pricing","returned","working");
    List<String> actions(Role role) {
        return switch(role) {
            case DISPATCH -> switch(state) {
                case "new" -> List.of("assign","reject");
                case "assigned","checking","returned" -> List.of("assign","pause","reject");
                case "pricing","working" -> assigned ? List.of("pause") : List.of("assign","pause","reject");
                case "paused" -> List.of("resume","assign","reject");
                default -> List.of();
            };
            case OWNER -> switch(state) {
                case "accepting" -> List.of("confirm","rework");
                case "closed" -> amount>0 ? List.of("convert") : List.of();
                default -> List.of();
            };
            case HEAD -> assigned && state.equals("pricing") ? List.of("approve","return","terminate") : List.of();
            case WORKER -> !assigned ? List.of() : switch(state) {
                case "assigned" -> List.of("accept","decline");
                case "checking","returned" -> List.of("free","quote","progress");
                case "working" -> List.of("finish","quote","progress");
                default -> List.of();
            };
        };
    }
    boolean todo(Role role) {
        return switch(role) {
            case DISPATCH -> state.equals("new") || state.equals("paused") || (!assigned && OPEN.contains(state));
            case OWNER -> state.equals("draft") || !actions(role).isEmpty();
            default -> !actions(role).isEmpty();
        };
    }
    RepairFlow apply(Role role,String action,long cents) {
        if(!actions(role).contains(action)) throw forbidden();
        String next=switch(action) {
            case "assign" -> "assigned";
            case "decline" -> "new";
            case "accept" -> "checking";
            case "progress" -> state;
            case "reject","terminate" -> "rejected";
            case "pause" -> "paused";
            case "resume" -> prior;
            case "quote" -> "pricing";
            case "return" -> "returned";
            case "approve","free" -> "working";
            case "finish" -> "accepting";
            case "rework" -> "working";
            case "confirm" -> "closed";
            case "convert" -> "draft";
            default -> throw invalid("请选择有效操作");
        };
        if(action.equals("quote") && (cents<1 || cents>cn.campus.office.reimbursement.MaterialPolicy.MAX_CENTS))
            throw invalid("请填写有效报价金额");
        long newAmount=switch(action) {
            case "assign","decline","free" -> 0;
            case "quote" -> cents;
            default -> amount;
        };
        return new RepairFlow(next,action.equals("pause")?state:"",quote+(action.equals("quote")?1:0),newAmount,
            action.equals("assign") || (!action.equals("decline") && assigned));
    }
}
