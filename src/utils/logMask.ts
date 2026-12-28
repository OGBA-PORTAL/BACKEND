/** Invite tokens and checkout ids are bearer secrets: they must never be written to the access log. */
export function maskUrl(url: string): string {
    return url
        .replace(/(\/(?:org-)?invites\/)[^/?#\s]+/gi, '$1***')
        .replace(/([?&](?:token|checkoutId|checkout_id)=)[^&#\s]*/gi, '$1***');
}
