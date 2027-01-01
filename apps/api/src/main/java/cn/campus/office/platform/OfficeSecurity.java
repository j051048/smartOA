package cn.campus.office.platform;

import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.IOException;
import java.util.List;
import org.springframework.context.annotation.*;
import org.springframework.http.HttpMethod;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.AnonymousAuthenticationFilter;
import org.springframework.web.filter.OncePerRequestFilter;

@Configuration
@Profile("local")
class OfficeSecurity {
    record Ticket(String token, OfficeStore.Account user) {
        public String toString() { return "campus-user:" + user.id(); }
    }

    @Bean
    SecurityFilterChain campusFilterChain(HttpSecurity http,OfficeStore store,DashboardReads reads) throws Exception {
        var bearer = new OncePerRequestFilter() {
            @Override protected void doFilterInternal(HttpServletRequest req,HttpServletResponse resp,
                    FilterChain chain) throws ServletException,IOException {
                var header=req.getHeader("Authorization");
                if(header!=null) {
                    try {
                        var token=store.token(header);
                        var principal=new Ticket(token,store.actor(token));
                        SecurityContextHolder.getContext().setAuthentication(
                            UsernamePasswordAuthenticationToken.authenticated(principal,null,List.of()));
                    } catch(OfficeError invalid) {
                        SecurityContextHolder.clearContext();
                    }
                }
                try { chain.doFilter(req,resp); }
                finally { if (!"GET".equals(req.getMethod())) reads.changed(); }
            }
        };
        return http.sessionManagement(s->s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .csrf(c->c.ignoringRequestMatchers("/api/v1/**"))
            .requestCache(c->c.disable())
            .addFilterBefore(bearer,AnonymousAuthenticationFilter.class)
            .exceptionHandling(e->e
                .authenticationEntryPoint((req,resp,ex)->{
                    boolean business=req.getRequestURI().matches("/api/v1/(auth|admin|commercial|agents|ai|travels|purchases|attachments|material-previews|claim-drafts|claims|notifications|messages|risk|payments|budgets|reimbursements|workbench|schedules|repairs|food|meals|leaves|announcements|meetings|venues|bookings)(/.*)?");
                    error(resp,business?401:403,business?"请登录或重新登录":"无权访问");
                })
                .accessDeniedHandler((req,resp,ex)->error(resp,403,"无权访问")))
            .authorizeHttpRequests(auth->auth
                .requestMatchers(HttpMethod.GET,"/api/v1/status","/api/v1/auth/wechat/config",
                    "/api/v1/auth/repair-official/callback").permitAll()
                .requestMatchers(HttpMethod.POST,"/api/v1/auth/login","/api/v1/auth/wechat/login").permitAll()
                .requestMatchers("/api/v1/messages","/api/v1/messages/**").authenticated()
                .requestMatchers("/api/v1/commercial/approvals")
                    .access((identity,ctx)->new AuthorizationDecision(
                        identity.get().getPrincipal() instanceof Ticket ticket && ticket.user().has("school_leader")))
                .requestMatchers("/api/v1/admin/payment-policy","/api/v1/admin/console","/api/v1/admin/delivery","/api/v1/admin/service",
                    "/api/v1/admin/commercial","/api/v1/admin/commercial/**",
                    "/api/v1/admin/material-policies","/api/v1/admin/material-policies/**",
                    "/api/v1/admin/onboarding","/api/v1/admin/maintenance","/api/v1/admin/runtime-health",
                    "/api/v1/admin/models","/api/v1/admin/models/**","/api/v1/admin/modules","/api/v1/admin/agents","/api/v1/admin/approval-center","/api/v1/admin/approval-center/**","/api/v1/admin/staff-import/**")
                    .access((identity,ctx)->new AuthorizationDecision(
                        identity.get().getPrincipal() instanceof Ticket ticket && ticket.user().has("super_admin")))
                .requestMatchers("/api/v1/claim-drafts","/api/v1/claim-drafts/**",
                    "/api/v1/material-previews","/api/v1/material-previews/**")
                    .access((identity,ctx)->new AuthorizationDecision(
                        identity.get().getPrincipal() instanceof Ticket ticket && ticket.user().has("teacher")
                        && !ticket.user().repairWorker() && !ticket.user().has("administrator") && !ticket.user().has("super_admin")))
                .requestMatchers("/api/v1/auth/**","/api/v1/workbench","/api/v1/workbench/preferences","/api/v1/schedules","/api/v1/schedules/**",
                    "/api/v1/repairs","/api/v1/repairs/**","/api/v1/attachments","/api/v1/attachments/**").authenticated()
                .requestMatchers(HttpMethod.POST,"/api/v1/risk/receipt-preview")
                    .access((identity,ctx)->new AuthorizationDecision(
                        identity.get().getPrincipal() instanceof Ticket ticket && !ticket.user().repairWorker()
                        && !ticket.user().has("administrator")))
                .requestMatchers(HttpMethod.POST,"/api/v1/reimbursements/precheck","/api/v1/ai/advice","/api/v1/ai/advice/feedback")
                    .access((identity,ctx)->new AuthorizationDecision(officeUser(identity.get().getPrincipal())))
                .requestMatchers("/api/v1/travels","/api/v1/travels/**","/api/v1/purchases","/api/v1/purchases/**","/api/v1/agents","/api/v1/agents/**","/api/v1/risk/current","/api/v1/risk/center","/api/v1/risk/records/**",
                    "/api/v1/admin/**","/api/v1/claims","/api/v1/claims/**","/api/v1/leaves","/api/v1/leaves/**",
                    "/api/v1/payments","/api/v1/payments/**",
                    "/api/v1/budgets","/api/v1/budgets/options","/api/v1/budgets/ledger",
                    "/api/v1/notifications","/api/v1/notifications/**","/api/v1/announcements","/api/v1/announcements/**",
                    "/api/v1/meetings","/api/v1/meetings/**","/api/v1/venues","/api/v1/venues/**",
                    "/api/v1/food","/api/v1/food/**","/api/v1/meals","/api/v1/meals/**","/api/v1/bookings","/api/v1/bookings/**")
                    .access((identity,ctx)->new AuthorizationDecision(officeUser(identity.get().getPrincipal())))
                .anyRequest().denyAll())
            .build();
    }
    static boolean officeUser(Object principal) {
        return principal instanceof Ticket ticket && !ticket.user().repairWorker();
    }
    private static void error(HttpServletResponse response,int code,String message) throws IOException {
        response.setStatus(code);
        response.setContentType("application/json;charset=UTF-8");
        response.getWriter().write("{\"message\":\""+message+"\"}");
    }
}
