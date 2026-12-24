/** Words of somebody else inside our own sentences: always marked, so that they can't be taken for ours. */

/** Marks inside become plain ones and lines become one, so that nobody can end the quotation and go on in our voice. */
export const quote = (text: string) => `“${text.replace(/\s+/g, ' ').trim().replace(/["“”„‟«»＂〝〞]/g, '\'')}”`
/** A name that a node chose. A plain one, such as support or order.refund, stands by itself. Anything longer could be a sentence. */
export const named = (name: string) => (/^[\w.:/-]{1,60}$/.test(name) ? name : quote(name))
