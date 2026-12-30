package cn.campus.office;

import cn.campus.office.platform.SchoolRuntime;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

@SpringBootApplication
public class CampusApplication {
    public static void main(String[] args) {
        try {
            if (java.util.Arrays.asList(args).contains("--initialize-school")) {
                if (args.length != 1) throw new IllegalArgumentException("Use --initialize-school as the only argument.");
                SchoolRuntime.initialize();
                return;
            }
            var app = new SpringApplication(CampusApplication.class);
            app.addInitializers(context -> SchoolRuntime.check(context.getEnvironment()));
            app.run(args);
        } catch(RuntimeException error) {
            String hint=SchoolRuntime.databaseTlsHint(error);
            if(hint!=null) System.err.println(hint);
            throw error;
        }
    }
}
