# USAJOBS Integration
USAJOBS API integration for Obsidian. Requires desktop Obsidian 1.12 or newer.

## Quick start

**`display`** chooses the layout. **`view`** chooses which jobs appear. **`fields`** chooses what you see for each job.

Copy the whole block, including the backticks, into your note. This one shows up to three tracked applications, starting with the earliest upcoming deadline.

````markdown
```usajobs
display: compact
view: tracking
closing: upcoming
sort: deadline
limit: 3
fields: links, title, countdown
```
````

- All options are optional. Leave the block empty for the full browser.
- Write one `key: value` per line. Omit unused lines. Use each key once. Put comments on separate lines starting with `#`.
- Separate alternatives with commas, without brackets. Combine different filters to narrow results. For example, `agency: USACE, EPA` plus `location: Texas` means either agency **and** a location containing Texas.
- Each block filters the shared feed and saved clips locally. Change plugin settings and refresh to retrieve a different set of openings. Clipping, setting aside, restoring and marking jobs seen affect every block.

## Layout and views

### display

**Default** `full`,  **Example** `display: compact`

| Value | What appears |
| --- | --- |
| `full` | Standard browser with tabs, search, refresh and listing details. |
| `compact` | Short rows. Use `fields: links, title, deadline` for a single line when the title fits. |
| `table` | One column per field in the order listed. |
| `dashboard` | Clickable counts. Select a tile to expand matching rows. Select it again to collapse. |
| `search` | Search bar and sort menu. Rows appear after you type. Escape clears the input. |

### title

**Default** No heading,  **Example** `title: Federal applications`

Adds a plain-text heading above the block. The `title` inside [[#fields]] is the job title.

### view

**Default** `browse`,  **Example** `view: tracking`

| Value | Included listings |
| --- | --- |
| `browse` | Feed openings you haven't saved or set aside. |
| `new` | Browse openings the plugin first found after the initial refresh and still marks as new. |
| `tracking` | Saved clips whose `status` checkbox is unchecked or missing. |
| `completed` | Saved clips with `status` checked. |
| `set-aside` | Openings hidden manually or by your Set aside settings. |

Specifying `view` hides the tabs. Add `show-tabs: true` to start on that tab and keep the others available. Set aside is only available as a fixed view, a Browse filter or a dashboard tile.

An empty block can start on Tracking or Completed when Browse is empty. The plugin identifies clips across the vault by their USAJOBS source URL or legacy `usajobs_id`. One clip appears per posting, with completed clips taking priority.

### views

**Dashboard only**,  **Default** `browse, new, tracking, completed`  
**Example** `views: tracking, completed, set-aside`

Use any [[#view]] values in the desired order. Use `view` for a single tile or `views` for several. Never use both together. Counts include every match before [[#limit]] applies. New is part of Browse, so adding those counts would double-count jobs.

## Listing filters

All filters default to unrestricted. Matching ignores capitalization. Searchable text can include details you have hidden with [[#fields]].

### search

**Example** `search: usace fort worth`

Every space-separated word must occur somewhere in the searchable data. Words can appear in different fields and in any order. Search includes the title, agency, available acronyms, location, series, grade, ID, dates and cached excerpts. A phrase in quotes still splits into words. Typing in the search box narrows the fixed search further.

| If you want… | Use |
| --- | --- |
| A permanent filter | `search: law clerk` |
| A search bar that starts empty | `display: search` |
| A search button beside an existing list | `show-search: true` |

### exclude

**Example** `exclude: immigration, criminal prosecution`

Drops a listing if **any** listed word or phrase occurs in the searchable data. Each comma-separated phrase matches as one continuous piece of text. This only hides results in the current block.

### agency

**Example** `agency: USACE, Department of Energy`

Matches any agency or department name fragment, or an exact acronym from the official agency list. If an acronym fails, try a distinctive part of the agency name.

### series

**Example** `series: 0904, 0905, 0999`

Matches any listed occupational series. Keep all four digits, including leading zeros. A job can match a secondary series even if the row shows only the main one.

### location

**Example** `location: Dallas, Fort Worth`

Matches any fragment of the location text. Commas separate alternatives, so `Dallas, Texas` also matches other Texas locations. A listing labeled “Multiple Locations” may lack the city you searched for.

### category

**Example** `category: spring, summer`

| Value | Meaning |
| --- | --- |
| `postgraduate` | Likely postgraduate roles, including honors programs and law clerk openings. |
| `fall`, `spring`, `summer` | Student opportunities mentioning the term. A listing can match several terms. |
| `check-eligibility` | Potential opportunities with uncertain timing or qualifications. |
| `other` | Jobs outside the categories above. |

These are estimates from job series and announcement wording across all years. A fixed category works even when Student Options is off. Verify the actual term and qualifications on the listing.

## Dates

### closing

**Default** Any closing date,  **Example** `closing: 14d`

Filters by the displayed deadline in your configured time zone. Use `view: tracking` to see application deadlines for jobs you saved. For an older clip with no known cutoff, the plugin uses its saved calendar date.

### posted

**Default** Any publication date,  **Example** `posted: 3d`

Filters by the agency's publication day. This differs from `view: new`, which depends on when the plugin discovered the opening. You can combine `posted` and `closing`.

### Date values

| Value | `closing` | `posted` |
| --- | --- | --- |
| `today` | Closes today | Published today |
| `tomorrow` | Closes tomorrow | Unavailable |
| `upcoming` | Today onward, excluding known expired cutoffs | Unavailable |
| `overdue` | Earlier days or a known cutoff already passed | Unavailable |
| `7d` | Today through 7 days ahead, excluding known expired cutoffs | 7 days ago through today |
| `this-month` | Current calendar month | Current calendar month |
| `note-month` | Month in the filename | Month in the filename |
| `note-day` | Day in the filename | Day in the filename |
| `2027-01` | January 2027 | January 2027 |
| `2027-01-14` | January 14, 2027 | January 14, 2027 |

Replace `7` with any one- to four-digit number. Both endpoints count. For exactly seven calendar dates including today, use `6d`. Exact dates and months include past cutoffs. A date filter skips jobs missing that date.

**Filename rules**,  `note-month` reads a leading `YYYY-MM` from a monthly or daily filename. `note-day` needs a leading `YYYY-MM-DD`. Both use the source note's filename, regardless of aliases. January's note keeps its January filter in February, but it still uses the current feed and clips.

## Rows and columns

### fields

**Example** `fields: deadline, title, agency, links`

Include `title` whenever you specify fields. Your list replaces the defaults. Tables follow your column order. Other displays keep icons on the left, details under the title and dates on the right.

| Field | What it shows |
| --- | --- |
| `links` | Globe opens USAJOBS. Document opens your clip. Document-plus creates a clip. |
| `title` | Job title, required. Saved views prefer the note's title property. |
| `agency` | Agency name or saved author. |
| `location` | Reported location. |
| `series` | Occupational series code. |
| `grade` | Grade or grade range when available. |
| `posted` | Publication date. |
| `deadline` | Closing date. Hover for a known cutoff. |
| `countdown` | Today, Tomorrow, days remaining or Past due. Blank for completed applications. |
| `alerts` | New, possible applicant cap or changed date. Outside tables only. |
| `preview` | Expandable summary and qualifications when available. Outside tables only. |
| `actions` | Set aside, Restore, deadline updates and applicable New controls. Outside tables only. |

**Full defaults**

```text
fields: links, title, agency, location, deadline, countdown, alerts, preview, actions
```

**All other displays**

```text
fields: links, title, agency, deadline
```

### sort

**Default** `fit`,  **Example** `sort: deadline`

| Value | First results |
| --- | --- |
| `fit` | Prioritizes highlight matches. Student Options also considers category and grade. Tracking and Completed use earliest deadline. |
| `deadline` | Earliest closing date, including overdue jobs. Add `closing: upcoming` to skip expired ones. |
| `newest` | Most recently published. |
| `agency` | Agency names A–Z. |
| `title` | Job titles A–Z. |

`closing-soon` also works for `deadline`. Ties fall back to deadline, then title.

### limit

**Default** 10 for full, 5 otherwise,  **Range** 1–100,  **Example** `limit: 3`

Caps visible rows after filtering and sorting. To start with three and let yourself reveal more, pair it with `show-more: true`. Counts still show all matches. Marking matches as seen affects all matches, including later pages.

## Controls

Use `true` or `false` for every option in this section.

### show-tabs

**Example** `show-tabs: false`,  **Default** On for full without an explicit view.

Shows Browse, New, Tracking and Completed. Unavailable on dashboards and fixed set-aside views.

### show-search

**Example** `show-search: true`,  **Default** On for full and search.

Adds local search and sorting. Search mode requires this control. Hiding it leaves fixed `search` and `sort` settings active.

### show-refresh

**Example** `show-refresh: true`,  **Default** On for full.

Shows the refresh button and feed status. Refresh updates the shared listings across the vault.

### show-filter

**Example** `show-filter: false`,  **Default** On for full with Browse available and no fixed category.

Shows the Browse dropdown when Student Options is enabled or matching set-aside jobs exist. Requires access to Browse. Unavailable on dashboards.

### show-more

**Example** `show-more: true`,  **Default** On unless you specify a limit.

Adds a button to reveal another page when more matches exist. Each click adds the number of rows set by [[#limit]].

### hide-empty

**Example** `hide-empty: true`,  **Default** Off.

Hides a static block and its heading when it has no matches. Tabs, search, refresh and a visible filter keep interactive lists accessible. A dashboard hides only if every chosen count is zero and search and refresh are off.

## Templates

### Daily deadline list

Use in a daily note named like `2027-01-14.md`.

````markdown
```usajobs
display: compact
view: tracking
closing: note-day
fields: links, title, agency
hide-empty: true
```
````

### Monthly deadline table

````markdown
```usajobs
display: table
view: tracking
closing: note-month
sort: deadline
fields: deadline, title, agency, links
```
````

### Clickable application counts

````markdown
```usajobs
display: dashboard
views: new, tracking, completed
sort: deadline
limit: 3
show-more: true
```
````

### Agency search bar

````markdown
```usajobs
display: search
agency: USACE, EPA
fields: links, title, location, deadline
```
````

## Troubleshooting

| Symptom | Check |
| --- | --- |
| A saved job disappeared from Browse | Look in Tracking or Completed. For a dismissed job use `view: set-aside`. |
| A job appears on USAJOBS but never in the block | Check the shared series and keyword settings, refresh, then remove local filters one at a time. |
| A count is larger than the list | Check `limit`. Add `show-more: true` to page through results. |
| Search mode looks empty | Type a word. Use `display: compact` with `search: USACE` for immediate results. |
| An older clip fails a filter | Its saved properties may lack the date, series or location once the job leaves the feed. |
| A table reports a field error | Include `title` and remove `preview`, `alerts` and `actions`. |
| A block reports an option error | Check spelling, repeated keys and empty values. Use one line per option. |
