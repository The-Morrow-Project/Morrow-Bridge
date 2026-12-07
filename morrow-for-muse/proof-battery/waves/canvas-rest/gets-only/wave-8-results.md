# Wave 8 GET results (2026-09-21, live via browser task, course 1001)

Session: id 5001 "Braden Riggins", alive. Nothing created, modified, or deleted.

| op_id | catalog | status | note |
|---|---|---|---|
| g8-anchor-sections | C-400 equiv | 200 | ANCHOR; {S}=85641 |
| g8-1 | C-399 | 200 | section 85641 "Braden's Test 2" show |
| g8-2 | C-225 | 200 | group_categories: 1 row, id 1975 "Morrow sweep" (pre-existing, 2026-09-16) |
| g8-3 | C-227 | 200 | [] groups |
| g8-4 | C-222 | 4xx probe | {"status":"unauthorized"} on group_categories/export_tags at course scope |
| g8-5 | C-223 | 4xx probe | {"status":"unauthorized"} on differentiation_tag_candidate_count at course scope |
| g8-6 | C-226 | 200 | bulk_user_tags: {} |

Proven GET ops this wave: C-399, C-225, C-227, C-226 (4).
Probe data: C-222, C-223 unauthorized at course scope (likely need admin/account context or the differentiation-tags feature).
