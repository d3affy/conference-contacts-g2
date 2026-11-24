# What a public Luma event link yields for G2

Measured on 24 November 2026. The comparison used anonymous HTTP GETs with no cookies, account, ticket token or API key. The venue and agenda information below comes from what the organizer actually published.

## Results

| Public event | Guest count shown by Luma | Host profiles | Featured guest profiles | Named presenters in agenda | Exact full-name overlaps between profiles and agenda | Distinct published names across both |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [2026 Super Demo Day](https://luma.com/2a7wm1zs), San Francisco, Nov 16 | 551 (“Went”) | 1 | 10 | 19 | 1 | **29** |
| [Software Craftsmanship For The AI Age](https://luma.com/AI4Nov26), London, Nov 24 | Hidden | 1 | 0 | 4 | 0 | **5** |

The San Francisco program lists 5, 4, 5 and 5 presenters in four demo blocks. The second block's heading says five but only four names are printed. Lotte Verheyden appears both as a featured guest and as a presenter. In London the program lists four distinct panellists including the talk speaker. The anonymous London response has guest-list visibility disabled and a zero placeholder for the guest count, so total attendance is unknown. These are public listings and schedules, not evidence of check-in. [Luma's visibility rules](https://help.luma.com/p/event-guest-list)

## Repositories tested on the same URLs

| Method | San Francisco | London | What ran |
| --- | --- | --- | --- |
| [Event Radar](https://github.com/KShivendu/event-radar/blob/dd743c1cb9506cd39f60e557deb996bc20b6af5c/scraper/sources/luma_people.py) | 11 profiles | 1 profile | The pinned anonymous URL resolver, event fetcher, normalizer and people extractor. Both the event-detail response and the public page's embedded data yielded the same profile IDs. |
| [pieakshat/luma-scraper](https://github.com/pieakshat/luma-scraper/blob/b0db69fb2e7ff16c6c86668abf8858b31540f189/luma_scraper.py#L335-L363) | 1 host | 1 host | Ran the organizer-name selector logic on the public HTML. Each name matched the visible Hosted By section. The parser takes one organizer and does not enumerate featured guests. |
| [eventOS](https://github.com/rohan2025/eventOS/blob/15792f7ed8225dd4cf53c494eaf531c8d3799411/src/app/api/fetch-luma-event/route.ts) | Event metadata, 0 profiles | Event metadata, 0 profiles | Exercised its metadata parsing logic independently of the service on the public HTML. It returned a title, date, location and truncated Open Graph description for each event. Neither description included the speaker program. |

The agenda counts are a separate extraction from the organizer's visible event description. For San Francisco we counted the named company/presenter entries within each demo block. For London we counted the names under “Panellists”. Guest and host rows were deduplicated by Luma profile ID. Agenda names were compared with profile names after Unicode normalization, case folding and whitespace normalization. The sole San Francisco match was also checked in the published program. A name collision in a different event would require corroboration before attaching social links.

## Fields available to a glasses card

| Filled field in the public profile rows | San Francisco, 11 profiles | London, 1 host profile |
| --- | ---: | ---: |
| Display name | 11 | 1 |
| LinkedIn handle | 11 | 1 |
| X handle | 6 | 1 |
| Short bio | 6 | 0 |
| Personal website | 2 | 1 |
| Dedicated job title, employer, Telegram handle or booth field | 0 | 0 |

Counts mean a nonempty field. We did not open social accounts to verify ownership or enrich profiles externally. In San Francisco all ten featured guests had a LinkedIn handle, and six had a bio. Some bios explicitly state a job or company. The agenda provides a company and a local demo **block** for each of the 19 presenters. In London it provides a professional role for all four panellists, the venue and the group program. Individual arrival times and live positions remain unknown.

The simulator example uses the existing G2 renderer and a single temporary card. The two sources supply Lotte Verheyden’s name, association with Langfuse, 16:00–17:00 Pacific demo block and presence of X and LinkedIn links. “Demo presenter” describes the scheduled activity. The question is original suggested copy. The static screenshot demonstrates how those fields fit; it does not establish a live import in the application.
