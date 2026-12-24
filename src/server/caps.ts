/**
 * Every limit on how much others can use or fill up, in one place. Generous for the site and a handful of nodes, and tight for somebody
 * who wants to fill the disk or keep the server busy. An honest sender should never meet one.
 */

/**
 * On what is kept. The database itself holds to these (table `caps`, migrations/006_hardening.sql), so that also a server that was broken into
 * can't get past them. `migrate` writes them there: after a change here, run it.
 */
export const KEPT = {
  /** New ones in a day (UTC), for each key of the site. */
  requests_a_day: 1000,
  payments_a_day: 5000,
  deletes_a_day: 1000,
  /** New ones in a day (UTC), for each key of a node. */
  events_a_day: 20_000,
  /** In all, for each customer of the site. */
  requests_of_a_customer: 100,
  payments_of_a_customer: 1000,
  /** Of each node. The oldest go first. */
  events_of_a_node: 20_000,
  days_of_events: 90,
}

/** For strangers: what the addresses under /intake take. */
export const INTAKE = {
  requestBytes: 32 * 1024,
  eventBytes: 64 * 1024,
  /** Requests in a minute. An address may be shared, such as by nodes at the same host. */
  perAddress: 600,
  perKey: 300,
  /** At the same moment, for each address. */
  openPerAddress: 30,
  /** For the body, once the pass is right. */
  bodyMs: 5_000,
}

/** For people. */
export const APP = {
  signInsPerMinute: 20,
  /** A page asks for many things at once, and a slow node holds each of them. */
  openPerAddress: 60,
}

/** For every connection, before anything is known about who it is. */
export const CONNECTION = {
  headersMs: 8_000,
  /** Headers and body together. */
  requestMs: 15_000,
  /** How often Node looks for those that are too slow. */
  lookEveryMs: 2_000,
}

/** For what a node is asked. */
export const NODE = {
  /** One question. A node may have to wake up first. */
  questionMs: 20_000,
  /** All questions of one preview, overview, summary or "Find the fault" together. */
  allMs: 25_000,
  answerBytes: 2 * 1024 * 1024,
  /** How deep lists and objects in an answer may lie in each other. */
  answerDepth: 64,
}

/** Lines in one answer to a page. The rest comes with "More". */
export const PAGE = { requests: 50, home: 10, payments: 20 }
