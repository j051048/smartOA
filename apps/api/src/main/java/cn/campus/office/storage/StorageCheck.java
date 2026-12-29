package cn.campus.office.storage;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Profile;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.stereotype.Component;

/** Explicit local storage diagnostics. No data creation, migrations or starter accounts. */
@Profile("storage")
@Component
class StorageCheck implements ApplicationRunner {
    private final SchemaMapper schema;
    private final RedisConnectionFactory redis;

    StorageCheck(SchemaMapper schema, RedisConnectionFactory redis) {
        this.schema = schema;
        this.redis = redis;
    }

    @Override
    public void run(ApplicationArguments args) {
        if (schema.tableCount() != 9) throw new IllegalStateException("校园业务表不完整");
        try (var connection = redis.getConnection()) {
            if (!"PONG".equals(connection.ping())) throw new IllegalStateException("Redis 未就绪");
        }
        System.out.println("MySQL 校园表和 Redis 连接检查通过。");
    }

    @Mapper
    @Profile("storage")
    public interface SchemaMapper {
        @Select("""
            SELECT COUNT(*) FROM information_schema.tables
             WHERE table_schema = DATABASE() AND table_name IN
             ('campus_school','campus_org_unit','campus_user','campus_role_grant','campus_rule_version',
              'campus_claim_revision','campus_approval_record','campus_attachment','campus_risk_task')
            """)
        int tableCount();
    }
}
