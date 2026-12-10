import { supabase } from '../config/supabase.js';
import { logger } from '../lib/logger.js';

export const SNAPSHOT_BUCKET = 'proctor-snapshots';
export const SNAPSHOT_RETENTION_DAYS = 30;

/** Stores one violation snapshot in the PRIVATE bucket and returns its path. Failure never blocks the exam: evidence is best-effort. */
export async function saveSnapshot(attemptId: string, type: string, base64Jpeg: string): Promise<string | null> {
    try {
        await supabase.storage.createBucket(SNAPSHOT_BUCKET, { public: false, fileSizeLimit: 200 * 1024 }); // errors if it exists: fine
        const path = `${attemptId}/${Date.now()}-${type}.jpg`;
        const { error } = await supabase.storage
            .from(SNAPSHOT_BUCKET)
            .upload(path, Buffer.from(base64Jpeg, 'base64'), { contentType: 'image/jpeg' });
        if (error) throw error;
        return path;
    } catch (err) {
        logger.warn({ err, attemptId }, 'Could not store proctor snapshot');
        return null;
    }
}

/** Short-lived links for admins reviewing an attempt. */
export async function signedUrls(paths: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (paths.length === 0) return out;
    const { data } = await supabase.storage.from(SNAPSHOT_BUCKET).createSignedUrls(paths, 300);
    for (const item of data ?? []) if (item.path && item.signedUrl) out.set(item.path, item.signedUrl);
    return out;
}

/** Deletes snapshots older than the retention period (children's images are not kept indefinitely). Returns how many were removed. */
export async function purgeExpiredSnapshots(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - SNAPSHOT_RETENTION_DAYS * 86_400_000).toISOString();
    const { data } = await supabase
        .from('proctor_events')
        .select('id, snapshotPath')
        .not('snapshotPath', 'is', null)
        .lt('createdAt', cutoff)
        .limit(500);
    const rows = (data ?? []) as { id: string; snapshotPath: string }[];
    if (rows.length === 0) return 0;
    await supabase.storage.from(SNAPSHOT_BUCKET).remove(rows.map((r) => r.snapshotPath));
    await supabase
        .from('proctor_events')
        .update({ snapshotPath: null })
        .in(
            'id',
            rows.map((r) => r.id),
        );
    return rows.length;
}
