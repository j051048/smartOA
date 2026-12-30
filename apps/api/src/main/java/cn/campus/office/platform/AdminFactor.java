package cn.campus.office.platform;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.function.LongPredicate;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Optional school administrator TOTP. One operator-provisioned identity per instance. */
final class AdminFactor {
    private final SecretKeySpec key;
    private final byte[] scope;

    AdminFactor(boolean school,String secret) {
        if(secret==null) {
            key=null;
            scope=new byte[0];
            return;
        }
        if(!school || !secret.matches("[A-Z2-7]{32}"))
            throw new IllegalStateException("Check school administrator TOTP configuration.");
        byte[] decoded=new byte[20];
        int value=0,bits=0,index=0;
        for(char c:secret.toCharArray()) {
            value=(value<<5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c);
            bits+=5;
            if(bits>=8) {
                bits-=8;
                decoded[index++]=(byte)(value>>>bits);
            }
        }
        key=new SecretKeySpec(decoded,"HmacSHA1");
        scope=OfficeStore.digest(decoded);
        java.util.Arrays.fill(decoded,(byte)0);
    }

    boolean enabled() { return key!=null; }

    // Separate school sessions from pre-RC1 sessions. Active keys also separate sessions on rotation.
    byte[] sessionHash(byte[] token) {
        return OfficeStore.digest(ByteBuffer.allocate(1+scope.length+token.length)
            .put((byte)1).put(scope).put(token).array());
    }

    // RFC 6238, 30 seconds, 6 digits. Each accepted interval is recorded once under the credential lock.
    long verify(String input,long epochSeconds,LongPredicate used) {
        if(key==null || input==null || !input.matches("[0-9]{6}")) return -1;
        try {
            Mac mac=Mac.getInstance("HmacSHA1");
            mac.init(key);
            long step=epochSeconds/30;
            for(long candidate:new long[]{step,step-1,step+1}) {
                byte[] hash=mac.doFinal(ByteBuffer.allocate(8).putLong(candidate).array());
                int binary=ByteBuffer.wrap(hash,hash[hash.length-1]&15,4).getInt() & 0x7fffffff;
                String code=Integer.toString(1_000_000+binary%1_000_000).substring(1);
                if(MessageDigest.isEqual(code.getBytes(StandardCharsets.US_ASCII),input.getBytes(StandardCharsets.US_ASCII)))
                    return used.test(candidate)?-1:candidate;
            }
            return -1;
        } catch(GeneralSecurityException unavailable) { throw new IllegalStateException("TOTP unavailable",unavailable); }
    }
}
