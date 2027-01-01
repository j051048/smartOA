package cn.campus.office.api;

import java.io.IOException;
import java.io.InputStream;
import java.util.Properties;
import java.util.regex.Pattern;
import org.springframework.core.env.Environment;

/** Build metadata baked into the API artifact; never read from a runtime secret or mutable file. */
final class BuildInfo {
    private static final Pattern REVISION = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._-]{0,127}");
    private final String version;
    private final String revision;

    private BuildInfo(String version, String revision) {
        this.version = version;
        this.revision = revision;
    }

    static BuildInfo load(Environment environment) {
        var properties = new Properties();
        try (InputStream stream = BuildInfo.class.getResourceAsStream("/build-info.properties")) {
            if (stream == null) throw new IllegalStateException("缺少构建版本信息");
            properties.load(stream);
        } catch (IOException error) {
            throw new IllegalStateException("无法读取构建版本信息", error);
        }
        String version = properties.getProperty("version", "").trim();
        if (!version.matches("[0-9]+\\.[0-9]+\\.[0-9]+(?:-rc\\.[0-9]+(?:\\.[0-9]+)?)?")) {
            throw new IllegalStateException("构建版本信息无效");
        }
        return new BuildInfo(version, revision(environment.getProperty("CAMPUS_BUILD_REVISION")));
    }

    static String revision(String value) {
        if (value == null) return null;
        String revision = value.trim();
        if (revision.isEmpty()) return null;
        if (!REVISION.matcher(revision).matches()) {
            throw new IllegalStateException("CAMPUS_BUILD_REVISION 格式无效");
        }
        return revision;
    }

    String version() {
        return version;
    }

    String revision() {
        return revision;
    }
}
