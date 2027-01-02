package cn.campus.office.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

class BuildInfoTest {
    @Test void versionComesFromTheFilteredArtifactAndRevisionIsOptional() {
        var info = BuildInfo.load(new MockEnvironment());
        assertEquals("1.0.0-rc.4.3", info.version());
        assertNull(info.revision());
        assertNull(BuildInfo.load(new MockEnvironment().withProperty("CAMPUS_BUILD_REVISION", "   ")).revision());
        assertEquals("abc123.rc-2", BuildInfo.load(
            new MockEnvironment().withProperty("CAMPUS_BUILD_REVISION", "  abc123.rc-2 ")).revision());
    }

    @Test void unsafeRevisionValuesAreRejectedWithoutEchoingThem() {
        for (String value : new String[]{"-starts-with-dash", "has space", "line\nbreak", "a".repeat(129), "标签"}) {
            var error = assertThrows(IllegalStateException.class, () -> BuildInfo.revision(value));
            assertEquals("CAMPUS_BUILD_REVISION 格式无效", error.getMessage());
        }
    }
}
