package cn.campus.office.platform;

import java.io.*;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.*;
import java.security.GeneralSecurityException;
import java.util.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import static java.nio.file.StandardOpenOption.*;

/**
 * Stage small pages in memory and encrypt overflow. A buffer belongs to one final
 * approval or one ZIP download. The key and IVs live only for that operation.
 */
final class ArchivePageBuffer implements AutoCloseable {
    private static final int LIMIT=4*1024*1024;
    private final int limit;
    private int retained;
    private FileChannel file;
    private SecretKey key;
    private record Block(byte[] memory,byte[] iv,long offset,int length) {}
    private final Map<Integer,Block> pages=new HashMap<>();

    ArchivePageBuffer() { this(LIMIT); }
    ArchivePageBuffer(int limit) { this.limit=limit; }
    int retainedBytes() { return retained; }

    void add(int no,byte[] page) throws IOException,GeneralSecurityException {
        if(page.length<=limit-retained) {
            pages.put(no,new Block(page,null,0,0));
            retained+=page.length;
            return;
        }
        if(file==null) {
            var generator=KeyGenerator.getInstance("AES");
            generator.init(256);
            key=generator.generateKey();
            var path=Path.of(System.getProperty("java.io.tmpdir"),"campus-"+UUID.randomUUID()+".tmp");
            file=FileChannel.open(path,CREATE_NEW,READ,WRITE,DELETE_ON_CLOSE);
        }
        var cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,key);
        var data=ByteBuffer.wrap(cipher.doFinal(page));
        pages.put(no,new Block(null,cipher.getIV(),file.position(),data.remaining()));
        while(data.hasRemaining())file.write(data);
    }

    byte[] take(int no) throws IOException,GeneralSecurityException {
        var block=pages.remove(no);
        if(block==null)throw new ArchiveEvidence.Damaged();
        if(block.memory!=null) {
            retained-=block.memory.length;
            return block.memory;
        }
        var data=ByteBuffer.allocate(block.length);
        while(data.hasRemaining()) {
            if(file.read(data,block.offset+data.position())<0)throw new EOFException();
        }
        var cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,key,new GCMParameterSpec(128,block.iv));
        return cipher.doFinal(data.array());
    }

    byte[] take(ArchiveEvidence.Part part) throws IOException,GeneralSecurityException {
        byte[] raw=take(part.no());
        if(raw.length!=part.size() || !ArchiveEvidence.hash(raw).equals(part.sha256()))
            throw new ArchiveEvidence.Damaged();
        return raw;
    }

    @Override public void close() throws IOException {
        pages.clear();
        retained=0;
        key=null;
        if(file!=null)file.close();
    }
}
