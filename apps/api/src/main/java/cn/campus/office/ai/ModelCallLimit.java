package cn.campus.office.ai;

import java.time.Duration;
import java.util.ArrayDeque;
import java.util.concurrent.RejectedExecutionException;
import java.util.function.LongSupplier;

/** Single-model version of nexus-ai-command's open/half-open circuit, plus a rolling rate cap. */
final class ModelCallLimit {
    private static final long MINUTE = Duration.ofMinutes(1).toNanos();
    private final ArrayDeque<Long> attempts = new ArrayDeque<>();
    private final LongSupplier clock;
    private final int maximum;
    private int failures;
    private long openedAt, generation;
    private boolean open, probing;

    ModelCallLimit(int maximum, LongSupplier clock) {
        this.maximum = maximum;
        this.clock = clock;
    }

    synchronized boolean available() {
        long now = clock.getAsLong();
        while (!attempts.isEmpty() && now - attempts.getFirst() >= MINUTE) attempts.removeFirst();
        return attempts.size() < maximum && (!open || !probing && now - openedAt >= MINUTE);
    }

    synchronized long acquire() {
        if (!available()) throw new RejectedExecutionException();
        attempts.addLast(clock.getAsLong());
        probing = open;
        return generation;
    }

    synchronized void finish(long ticket, boolean success, boolean throttled) {
        // An older call finishing after the breaker opened cannot bypass the recovery probe.
        if (ticket != generation) return;
        if (success) {
            failures = 0;
            open = probing = false;
        } else if (throttled || probing || ++failures >= 3) {
            generation++;
            open = true;
            probing = false;
            openedAt = clock.getAsLong();
        }
    }
}
