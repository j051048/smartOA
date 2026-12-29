package cn.campus.office.platform;

import java.util.Map;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.bind.*;
import org.springframework.web.multipart.*;
import org.springframework.web.multipart.support.MissingServletRequestPartException;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

class OfficeError extends RuntimeException {
    final int status;
    OfficeError(int status, String message) { super(message); this.status=status; }
    static OfficeError invalid(String reason) { return new OfficeError(400, reason); }
    static OfficeError forbidden() { return new OfficeError(403, "没有此项操作或数据的访问权限"); }
    static OfficeError missing() { return new OfficeError(404, "记录不存在"); }
    static OfficeError expired() { return new OfficeError(401, "登录已失效，请重新登录"); }
    static OfficeError conflict(String message) { return new OfficeError(409, message); }
}

@RestControllerAdvice
class OfficeErrors {
    @ExceptionHandler(OfficeError.class)
    ResponseEntity<?> office(OfficeError error) {
        return ResponseEntity.status(error.status).body(Map.of("message", error.getMessage()));
    }

    @ExceptionHandler(DuplicateKeyException.class)
    ResponseEntity<?> duplicate() {
        return office(OfficeError.conflict("编号、账号或请求重复，请刷新后核对"));
    }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    ResponseEntity<?> large() {
        return office(new OfficeError(413,"单个附件不得超过 5 MB"));
    }

    @ExceptionHandler({HttpMessageNotReadableException.class, MissingServletRequestPartException.class,
        MissingServletRequestParameterException.class, MethodArgumentTypeMismatchException.class, MultipartException.class})
    ResponseEntity<?> invalid() {
        return office(OfficeError.invalid("请核对请求字段、文件及格式"));
    }
}
