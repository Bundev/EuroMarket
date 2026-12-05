# SEO management

The existing public SEO service remains the source of canonical URLs, hreflang, JSON-LD and sitemap generation. The `/admin/seo` section stores language-specific overrides for site metadata, pages and categories, listing templates, local redirects, additional robots exclusions, audit runs and change history.

## Deployment

Migration `database/migrations/038_seo_management.sql` is required. It is included in `database/schema.sql` for new installations. Before applying it to the working database, stop the application, make and verify a full backup, confirm `SELECT DATABASE()` returns `euromarket`, then apply only migration 038. The migration does not alter existing SEO or listing data. **It has not been applied to the working database.** Until it is applied, the public site uses the existing SEO defaults and the admin section displays a migration-required message.

Rollback: first restore the prior application code. The new tables can remain unused. If removal of the new schema is specifically required, restore the verified pre-migration backup after separately reviewing any SEO settings created since deployment. Do not automatically restore the production database.

## Safety and scope

Only active administrators can use the admin routes. POST requests use the existing CSRF middleware, and settings changes use the existing administrative transaction log. Public redirects allow only local paths and reject loops and existing protected routes. The `index` setting cannot override an existing page-level noindex rule. Robots rules can add exclusions but cannot remove the built-in private-area exclusions. The sitemap uses active countries, published listings, active languages and page noindex settings. SEO values are plain text, escaped by EJS; social images accept only local image paths.

The internal audit uses database and SEO settings. It does not query Google Search Console or an external crawler. Country and city routes are not present in the current application, so the Regions tab is read-only. SEO audit findings should be checked manually against live rendered pages before publication.
