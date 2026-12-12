// Quick open's text searches (two letters or more): words in the chat's working folder, in this profile's chats, in
// local documents and in Paper notes. They run side by side, and their rows keep that order. A search that fails is
// one row in its own group, "Could not search Paper text", whose Enter searches again with quick open still open. It
// is never "Nothing matches": nobody knows whether that text holds the words. The status region counts the other
// rows and names each search that failed (quick-open.js#quickOpenSummary).
import { errorMessage } from './ui.js';

export const TEXT_SEARCH_MIN = 2;

// What went wrong, short: Electron's "Error invoking remote method 'x': Error:" wrapping says nothing to a person.
export function searchReason(error) {
  const bare = String(error?.message || error || '').replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(\w*Error:\s*)+/, '');
  const text = errorMessage({ message: bare }).trim();
  return text.length > 120 ? text.slice(0, 119) + '…' : text;
}

// A failed search's row. `failed` names the search for the status region; `stay` keeps quick open open on Enter.
export function failedSearchRow({ group, name }, error, retry) {
  const reason = searchReason(error);
  return { group, icon: 'rotate-cw', label: `Could not search ${name}${reason ? `: ${reason}` : '.'}`, hint: 'Try again', noFilter: true, failed: name, stay: true, run: retry };
}

// searches: [{ group, name, run: async () => rows }]. Every search starts at once; one that throws becomes its row.
export async function textSearchRows(searches, retry) {
  const results = await Promise.all(searches.map(async search => {
    try { return await search.run() || []; } catch (error) { return [failedSearchRow(search, error, retry)]; }
  }));
  return results.flat();
}
