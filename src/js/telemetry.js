// Origin-restricted browser submission; the allowlist is not submitter authentication.
const EDGE_FUNCTION_URL = 'https://YOUR_PROJECT_REF.supabase.co/functions/v1/benchmark-submit';
const EDGE_FUNCTION_V3_URL = 'https://YOUR_PROJECT_REF.supabase.co/functions/v1/benchmark-submit-v3';
const SUPABASE_ANON_KEY = 'YOUR_SUPABASE_ANON_KEY';

/**
 * Uploads benchmark results via the v3 Edge Function.
 * 
 * @param {string} implementation - "wasm" or "pure-js"
 * @param {object} result - The statistical result object from runBenchmarkN or runColdBenchmark
 */
export async function uploadBenchmarkV3(implementation, result) {
    try {
        const response = await fetch(EDGE_FUNCTION_V3_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
            },
            body: JSON.stringify({ implementation, result })
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            console.error('Benchmark upload v3 failed:', response.status, errorData.error || response.statusText);
            return false;
        }

        return true;
    } catch (e) {
        console.error('Failed to upload benchmark v3:', e);
        return false;
    }
}

/**
 * Uploads benchmark results via Edge Function (domain-restricted).
 * 
 * @param {string} implementation - "wasm" or "pure-js"
 * @param {object} result - The statistical result object from runBenchmarkN
 */
export async function uploadBenchmark(implementation, result) {
    try {
        const response = await fetch(EDGE_FUNCTION_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
            },
            body: JSON.stringify({ implementation, result })
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            console.error('Benchmark upload failed:', response.status, errorData.error || response.statusText);
            return false;
        }

        return true;
    } catch (e) {
        console.error('Failed to upload benchmark:', e);
        return false;
    }
}
