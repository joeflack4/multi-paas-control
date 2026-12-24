# Where to host client nodes: comparison for Joe's decision

Pages checked 2026-12-23. Nothing was bought, changed or signed up for. This is advice: the decision is Joe's. Not legal advice.

## Recommendation

1. **Option A: a new Google Cloud organization and billing account for the business, with one project per client.**
2. **Database: a paid Neon organization on Launch, one Neon project per client.** Health clients go in a second Neon organization on Scale. Cloud SQL is the fallback for a client who is busy all day or wants one supplier.
3. Set up the shared part now (about half a day, my estimate, almost free). Then a new client is one script. Offer B only when a client insists on owning the account.

**The main weak point is the same in all three options:** one GitHub repo deploys every client. Someone who can change `main` can reach every client. Separate projects don't fix that.

## Comparison

| | A. Joe's business Google Cloud | B. Client's own cloud | C. One AWS account per client |
|---|---|---|---|
| Quiet client, a month | **$3 to $6** (Neon), $10 to $13 (smallest Cloud SQL) | Same, client pays | **About $40** (Neon) or $50 (RDS) |
| Busy client, a month | **About $132** (Neon Launch), $100 (Cloud SQL) | Same, client pays | **About $159** (RDS) |
| Break-in at one node reaches | That client's project and database | That client's account | That client's account |
| Leaked deploy identity reaches | One project, if each client has its own | One client | One account, if each has its own role |
| Joe's own login reaches | Every client | Every client that gave him access | Every client |
| First setup (my estimate) | Half a day | Half a day to days: waits on the client | 1 to 2 days: new platform to him |
| Each later client (my estimate) | Under an hour with a script | Hours, and each one differs | 1 to 2 hours with a script |
| Keyless deploys from GitHub | Yes | Yes, if the client allows it | Yes |
| Sleeps when quiet | Yes, app and Neon. Cloud SQL doesn't | Same as A on Google | No, the app stays on |
| Health data | Yes, with agreements | Yes, but the client signs them | Yes, with an agreement |
| Hand over | Move the project, no downtime | Nothing to move: remove Joe | Account leaves the organization |
| Main limit | Project quota, number not published | Client's skills and patience | 10 accounts by default, sometimes fewer |

## Costs

**Assumptions:** US regions, list prices, 730 hours, 1 CPU. AI model use, tax and heavy data transfer are left out.
- **Quiet:** 5,000 runs a month of 20 seconds each, 1 GB of data, database awake 100 hours.
- **Busy:** 1.5 million seconds of running a month, one copy always warm, 20 GB of data, database always on.

| Part | Quiet | Busy | Source |
|---|---|---|---|
| Cloud Run | $0 in the free allowance, else $2.50 | $45 | [prices](https://cloud.google.com/run/pricing) |
| + Neon Launch | $3.20 | $87 (1 unit, about 4 GB memory) | [plans](https://neon.com/docs/introduction/plans) |
| + Neon Scale | $6 | $172 | same |
| + Cloud SQL | $10 (smallest, no uptime promise), $52 (smallest with one) | $54, or $107 with a standby | [prices](https://cloud.google.com/sql/pricing) |
| AWS app: Fargate, load balancer, public addresses | $36 | $109 (two copies, 2 GB each) | [Fargate](https://aws.amazon.com/fargate/pricing/), [balancer](https://aws.amazon.com/elasticloadbalancing/pricing/), [addresses](https://aws.amazon.com/vpc/pricing/) |
| + RDS Postgres | $14 (micro) | $50 (medium) | [prices](https://aws.amazon.com/rds/postgresql/pricing/) |

- Secrets, image storage and logs should add about $1 or less on Google for a quiet client.
- Cloud Run's free allowance is [shared by all projects on one billing account](https://cloud.google.com/run/pricing), so count on it once, not ten times.
- **Neon is cheaper when quiet. Cloud SQL is cheaper when always busy.**
- Ten quiet clients: roughly $30 to $60 a month on A, $400 or more on C.

## A. Business Google Cloud organization

- **Getting an organization:** either a domain plus [Cloud Identity](https://docs.cloud.google.com/resource-manager/docs/creating-managing-organization) (the [free edition](https://docs.cloud.google.com/identity/docs/editions) is enough), or a [standalone organization](https://docs.cloud.google.com/resource-manager/docs/standalone-organization-overview) with no domain. The second is only for new Google Cloud accounts, not Joe's existing one. I'd use a domain: the business owns it, not one Gmail login.
- **Safer by default:** new organizations [block downloadable service account keys](https://docs.cloud.google.com/resource-manager/docs/secure-by-default-organizations). They also restrict which outside accounts can get access, which matters if a client wants to look in.
- **Deploys:** GitHub gets a [short-lived Google login](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines). Use one deploy account per client project, and accept only this repo, `main`, and that client's GitHub environment. Google advises [keeping the trust setup in its own project](https://docs.cloud.google.com/iam/docs/best-practices-for-using-workload-identity-federation).
- **Sleeping:** Cloud Run [keeps an idle copy at most 15 minutes](https://docs.cloud.google.com/run/docs/container-contract). Neon sleeps after 5 and [wakes in a few hundred milliseconds](https://neon.com/docs/connect/connection-latency). The app's own start time needs measuring. One warm copy costs about $10 to $13 a month (0.5 to 1 GB memory).
- **Backups:** Neon Launch restores up to 7 days back, plus scheduled backups. Cloud SQL has [automatic backups, and can keep a final one after deletion](https://docs.cloud.google.com/sql/docs/postgres/backup-recovery/backups). With either, keep a nightly copy elsewhere.
- **Health and financial data:** Cloud Run and Cloud SQL are [covered by Google's health agreement](https://docs.cloud.google.com/docs/security/compliance/hipaa). Neon needs [Scale plus its own agreement](https://neon.com/docs/security/hipaa), and turning it on for a project can't be undone. I found no hosting block for ordinary financial data. Card numbers stay out.
- **Hand over:** a project can [move to the client's organization while running](https://docs.cloud.google.com/resource-manager/docs/project-migration), then switch to their billing. Neon has a [claim link](https://neon.com/docs/manage/orgs-project-transfer) that keeps the connection string. Change all passwords afterwards.
- **Shut down:** export the data, then delete both projects. Google [deletes fully after 30 days](https://docs.cloud.google.com/resource-manager/docs/creating-managing-projects).
- **Limits:** a project quota applies, and [an increase usually takes 2 business days and may need a payment](https://support.google.com/cloud/answer/6330231). Neon Launch allows [100 projects](https://neon.com/docs/introduction/plans).
- **Shared risk, billing:** if the billing account is suspended, [all its services stop](https://docs.cloud.google.com/billing/docs/how-to/resolve-issues), so every client goes down. Add a backup card.
- **Shared risk, Neon:** an [organization key](https://neon.com/docs/manage/api-keys) reaches every client's database. Give scripts keys limited to one project, which also can't delete it.
- **Support:** Neon Launch only answers [billing questions](https://neon.com/docs/introduction/support). Technical help needs Scale.

## B. Client's own account

- **Good:** cleanest ownership, bill and exit. The client signs the data agreements. Best for a client with its own IT team or strict rules.
- **Bad:** the client must open an account, add a card and approve access. Ten clients could mean ten different setups, and Joe can't fix what he has no access to.
- **How:** same script as A, run in a project the client made. Joe gets access to that project only.

## C. AWS accounts

- **App Runner is out:** [closed to new customers](https://docs.aws.amazon.com/apprunner/latest/dg/apprunner-availability-change.html). AWS points to [ECS Express Mode](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/express-service-overview.html), which sets up Fargate and a load balancer.
- **No real sleep:** Express Mode [keeps at least 1 copy by default](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/express-service-work.html), and the load balancer is billed all the time. A stopped RDS database [restarts after 7 days](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_StopInstance.html).
- **Good:** strong separation. One [health agreement can cover every account](https://docs.aws.amazon.com/artifact/latest/ug/managing-agreements.html). [GitHub deploys are keyless](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws).
- **Limits:** [10 accounts by default, and new organizations may get fewer](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_reference_limits.html). Closed accounts [count for 90 more days](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-closing.html).
- **Hand over:** the account can [leave as a standalone account](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_accounts_leave-as-member.html) once it has its own payment method.

## Why not a simpler platform?

They would work for a low-risk client, but they save little: the app already runs on Cloud Run.
- **Render:** [$25 a month plus use; health data needs the $499 plan](https://render.com/pricing), [plus 20%](https://render.com/docs/hipaa-compliance).
- **Fly.io:** cheap and can sleep, but its usual GitHub setup [stores a long-lived token](https://fly.io/docs/launch/continuous-deployment-with-github-actions/). Managed Postgres is [$4 for the smallest, then $38](https://fly.io/docs/mpg/).
- **Railway:** [$20 a month including $20 of use](https://docs.railway.com/pricing/plans), deploys [with a stored token](https://docs.railway.com/cli/deploying). A health agreement needs [a minimum monthly spend](https://docs.railway.com/enterprise/compliance).

## Setting up the first client

**Once, now:**
1. **Joe:** pick the business name and domain. Create the Google organization with its own admin login, two-step sign-in and a second recovery admin.
2. **Joe:** create the billing account, add a card and a backup card. Ask for a quota of about 15 projects.
3. **Joe:** create a separate paid Neon organization (Launch), with two-step sign-in and a spending alert. Don't let it suspend live clients.
4. **Can be automated:** a shared project for the GitHub trust setup and the Docker image. Client projects may only read the image.
5. **Can be automated:** write the new-client script and rehearse it with a fake client: create, deploy, restore a backup, delete.

**For each client:**

6. **Joe:** contract and data agreements. Choose Launch, Scale or Cloud SQL. Use a code name in files and project names.
7. **Can be automated:** Google project, billing link, services, accounts, secrets, deploy trust, alerts, and a [Cloud Run spend cap](https://docs.cloud.google.com/billing/docs/how-to/budgets-spend-caps). The cap doesn't cover Cloud SQL, and it stops the service when reached.
8. **Can be automated:** Neon project, 7-day restore, scheduled backups, nightly copy elsewhere.
9. **Joe:** make the model key with its own limit, and approve the first deploy.
10. **Can be automated:** deploy, health check, test restore.

**Protect `main`:** the repo is private, and GitHub's required approver for deployments [isn't available for private repos on Free, Pro or Team](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments). So use a passkey on GitHub, few collaborators, and a deploy step that Joe starts by hand for each client. New repos also use [a new identity format with ID numbers](https://docs.github.com/en/actions/reference/security/oidc), so older trust rules can't be copied as they are.

## What would change the recommendation

- **To B:** the client has its own IT team, or its rules say data must stay in its account.
- **To C:** a client requires AWS. Then do C for that client only.
- **To Cloud SQL:** the database is awake most of the day, the client wants one supplier, or a lawyer dislikes Neon's terms.
- **To a separate billing account or repo for one client:** a client too important to share those risks.

## Not confirmed

- Google's default number of projects for a new organization or billing account. The quota page gives no number.
- Whether Google's ban on [reselling its services](https://cloud.google.com/terms) touches A. Running an app for clients looks normal, but ask a lawyer. The same goes for Neon.
- Whether a standalone organization can sign the health agreement or move projects like a normal one.
- Whether a Google project can move to a client who has no organization. Going back to "no organization" [needs Google support](https://docs.cloud.google.com/resource-manager/docs/project-migration).
- Whether ECS Express Mode accepts zero copies. Even then, I found nothing that wakes it on a request.
- The number of public addresses AWS would bill: I assumed 3 when quiet, 4 when busy.
- How long the MultiPaaS image takes to start. Not measured.
- Setup times are my estimates, not measured. Nothing here was tested by deploying it.

## Where Control itself runs

Not decided, and nothing is set up. My advice, to check when the time comes:
- **Its own project** in the business organization, apart from every client's. Its database holds contacts, notes and the keys to every node.
- **Two parts:** the part that takes in signed messages from nodes and the site is open to the internet. The part for people sits behind Google's sign-in gate ([Identity-Aware Proxy](https://cloud.google.com/iap/docs/concepts-overview)), so a stranger never reaches the app's own sign-in.
- **Node keys in [Cloud KMS](https://cloud.google.com/kms/docs/algorithms)**, which signs with Ed25519 and doesn't give the key out.
- It costs about as much as one quiet node.
