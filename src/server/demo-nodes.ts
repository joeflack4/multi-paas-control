/** The seven made-up clients, each with one node. Used for development and for the demo online. */
export const DEMO_NODES = [
  ['harbor-books', 'Harbor Books', 'main', 'production', 'us-east'],
  ['pine-dental', 'Pine Dental', 'main', 'production', 'us-east'],
  ['lakeside-legal', 'Lakeside Legal', 'main', 'production', 'us-central'],
  ['northwind-repairs', 'Northwind Repairs', 'main', 'production', 'eu-west'],
  ['tidy-homes', 'Tidy Homes', 'main', 'production', 'us-west'],
  ['old-mill', 'Old Mill', 'main', 'production', 'us-east'],
  ['demo-shop', 'Demo Shop', 'test', 'test', 'us-east'],
] as const

export const DEMO_NODE_IDS: string[] = DEMO_NODES.map(([client, , label]) => `${client}-${label}`)
/** What says that a node is made up. */
export const DEMO_DATABASE = 'Made-up Postgres'
