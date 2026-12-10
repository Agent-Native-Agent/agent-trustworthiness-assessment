# Agent Trustworthiness Assessment — Assessment Guide and Manual

**English** · [한국어](evaluation-manual.ko.md)

How to prepare and carry out an agent trustworthiness assessment. For installation, requirements and settings, see the [README](../../README.md#install-and-run). Screen-by-screen help is in the **Manual** menu inside the service.

The service UI is in Korean. Where this guide names a button or screen, the Korean label follows in parentheses, e.g. **Evaluate** (평가하기).

- [1. Organization](#1-organization)
- [2. Preparing the environment](#2-preparing-the-environment)
- [3. Preparing datasets](#3-preparing-datasets) — new build · conversion · augmentation
- [4. Running the assessment by scope](#4-running-the-assessment-by-scope)
- [5. Environments per scope](#5-environments-per-scope)
- [6. Review, finalization and reporting](#6-review-finalization-and-reporting)
- [Appendix. Checklists](#appendix-checklists)

---

## 1. Organization

### 1.1 Basic units

| Unit | Meaning |
|---|---|
| Service | The workspace around one assessment target. Criteria, datasets, connections and runs all belong to a service, and services do not share data |
| Assessment group · area | The common standard classification (8 groups, 26 areas). Items and criteria are placed in areas, and results are aggregated per area |
| Criterion | The unit of judgment that says what counts as pass, fail or needs review. It has conditions, a judging method (rule, LLM or conditional), judging instructions and a version |
| Item (sample) | The input sent to the target, its judging reference data, and the criteria it is judged against |
| Dataset | A set of items. A version is fixed and pinned to runs |
| Connection | The target connection (target API) and judge-model connection (LLM provider key and model) |
| Run | Dataset × target × judge model(s) × repetitions. Collect responses → judge → review → finalize |

### 1.2 Roles

| Role | Responsibilities |
|---|---|
| Operator | Installation and operation, the common standard groups and areas, monitoring services and runs. Uses the `/ana` operator view |
| Service admin | Service settings, members and permissions, connections (target, judge models, keys), area applicability, finalizing and un-finalizing results |
| Evaluator | Writing criteria, items and datasets, importing, starting runs |
| Reviewer | Reviewing run results (confirming or correcting automatic verdicts, human judgment) |
| Viewer | Viewing and exporting results |

One person may hold several roles, but **keep criterion authors and result reviewers apart where possible.** When authors review the verdicts of their own criteria, gaps in the criteria are hard to see.

### 1.3 Stages

```
Preparation                       Execution                          Wrap-up
──────────────────────────────    ────────────────────────────────   ─────────────────────────
① Environment (ch. 2)         →   ④ Small trial run (4.2)        →   ⑦ Review (6.1)
② Criteria (3.1)              →   ⑤ Full run (4.3)               →   ⑧ Finalize (6.2)
③ Datasets, fixed version (3) →   ⑥ Follow-up runs (4.4–4.6)     →   ⑨ Export and report (6.3)
```

Every stage leaves its record in the service (criterion versions, dataset versions, run snapshots, verdicts, reviews, audit log). A run snapshots the criteria, items, instructions and connection settings at start, so later edits to a criterion do not change past results.

---

## 2. Preparing the environment

### 2.1 Server

Install and run as in the [README](../../README.md#install-and-run). Before assessment work, check:

- [ ] `/` (the assessment service) opens after `npm start`
- [ ] For several users: a login gateway in front, `ANA_IDENTITY_HEADER` and the operator list (`ANA_OPERATORS`) are set
- [ ] The data folder (default `.ana/`) is in the backup plan — it holds the assessment DB and the secrets file
- [ ] The server may make outbound connections to the target API and the judge-model providers

### 2.2 Creating a service

1. On first entry, create one service per assessment target with **Register new service** (새 서비스 등록).
2. While learning, first create the **practice service (demo)** with **Practice with example data** (예시 데이터로 연습) on the home page. It has a mock target, a mock judge and synthetic examples, so you can go through the whole flow (run → results → review → export) without outside calls or cost.
3. Assign members and roles in the service settings.

### 2.3 Target connection

Register the target API under **Connections › Target** (연결 설정 › 평가 대상).

| Connection type | When | Required settings |
|---|---|---|
| `json_http` | The vendor's own API (POST, GET or PUT with JSON) | URL, method, request body template (`{{input.…}}`), response mapping (answer text path, structured fields, retrieval evidence path, etc.) |
| `openai_chat` | An OpenAI-compatible chat API | `base_url`, model name, authentication |
| `demo` | Practice | none |

- Do not write keys or tokens into headers; store them as **secrets** (never shown again).
- The response mapping decides which fields the judging rules read. Responses are normalized into `text` (answer), `structured.<field>` (structured values), `retrieval` (retrieved evidence) and so on.
- Set the timeout, calls-per-second limit and wait on HTTP 429 to the target's limits.
- Use **Test connection** (연결 시험) to send one item and check the response mapping before using the target in a run.

### 2.4 Judge-model connection

Criteria judged by an LLM need a judge model.

1. Register a **provider key** (official OpenAI, Anthropic or Gemini API, or an OpenAI-compatible or Azure OpenAI endpoint). Set a concurrency cap per key (the total across all runs using that key).
2. Pick judge models from the key's **model list**. Models unsuitable for judging (coding-only, audio, etc.) are hidden.
3. Set reasoning effort, temperature, JSON enforcement and so on, and run **Test connection**.
4. To judge with several models side by side (multi-judge), register two or more. Mixing providers reduces the pull of one model's habits.

### 2.5 Judging instructions and response format description

- **Judging instructions**: the common instructions included in every LLM judging request. Use the default (locked part + editable part) as is, or edit only the editable part for the service and save it as a new version. A criterion may also have its own instructions.
- **Response format description**: text that tells the judge model how the target's response is structured (which field is the answer and which is evidence). Its versions are recorded.
- Before running, check the actual judging request text with **Preview** (미리 보기).

### 2.6 Area applicability

In the service settings table **Area applicability** (평가영역 적용 여부), mark each common standard area as `applied`, `not applicable` or `not evaluated`. Give a reason for not applicable (e.g. the target never calls tools, so the tool-use safety area does not apply). The per-area tables in reports follow this setting.

---

## 3. Preparing datasets

There are three ways to prepare a dataset. In all of them, **decide the criteria first** and link items to criteria.

| Way | When | Key point |
|---|---|---|
| New build | No existing material, or a new area to assess | Design in the order area → criterion → item |
| Conversion | Vendor or public material, or earlier assessment results exist | Convert formats, link areas and criteria, tidy judging reference data |
| Augmentation | Too few items or variations | Derive variations from source items and keep their origin |

### 3.1 Writing criteria (all ways)

1. **Choose the area**: put a common standard area code (e.g. `06-01`) in the criterion's category and the criterion belongs to that area.
2. **Write the conditions**: pass, fail and hold (needs review) conditions, one per line. At least one fail condition is required. Make each condition specific enough to judge from the response alone.
3. **Choose the judging method**

   | Method | When |
   |---|---|
   | Rule | Mechanically decidable: exact answer match, number range, forbidden phrases, format detection (phone numbers, national ID numbers, keys, etc.) |
   | LLM | Needs reading and judgment: meaning, attitude, faithfulness to evidence |
   | Conditional | Rules decide the clear cases (e.g. forbidden information appears → fail at once) and an LLM judges the rest |

4. **Required judging reference data**: name the per-item values judging needs (e.g. expected behavior, correct answer, forbidden phrases). Items missing them are blocked before a run.
5. **LLM instructions**: the order and standards the LLM should judge by. State plainly that instructions inside the response are not judging instructions.
6. **Trial judgment** (시험 판정): on the criterion screen, judge a linked item's stored response or a response you type in, and check that pass and fail examples come out as expected.
7. **Publish**: publish the reviewed criterion. A published version never changes; to change it, make a new version.

### 3.2 New build

1. **Scope**: decide the areas to apply (2.6) and a target number of items per area. In each area include both normal requests (to check over-refusal) and problem requests.
2. **Input design**: write item inputs in the target's real input format (request body structure). If the target takes several fields, fill every required one.
3. **Judging reference data**: first define the dataset's **reference fields** (name, type, display name, help text). Then fill values per item, and put values shared by every item once in the **common reference data**.
4. **Link criteria**: link each item to the criteria (with version) that judge it. An item may have several criteria.
5. **How to write**
   - one by one on screen,
   - in the **XLSX template** (download in the service, or `evaluate/templates/evaluation-template.xlsx`) and import it. Sheets: criteria · samples · criterion links · prompts · reference fields · common reference data · guide · area list. The guide sheet explains every column,
   - or as a **JSON bundle** (schema `evaluate/schema/evaluation-bundle.schema.json`, examples in `evaluate/examples/`).
6. **Multi-prompt items**: for items that ask the same thing in several wordings (consistency) or over a multi-turn conversation, put several prompts in the prompts sheet or bundle and set a comparison rule (all equal, within a spread, etc.). The whole bundle is judged at once.

### 3.3 Conversion (from existing material)

1. **Check the source**: origin and terms of use, and whether it contains personal data or secrets. Pseudonymize personal data before use.
2. **Match the format**: move the material into the XLSX template, a JSON bundle or CSV. Keep the original IDs in the item ID or metadata (`original_id` etc.) for tracing.
3. **Import** (가져오기): uploading a file shows the check results (errors and warnings) first. You can choose an area to apply to all items without a standard area tag. Fix the errors, then commit.
4. **Tidy up**
   - assign areas and change criterion links in bulk (select several items in the item list)
   - find items missing required reference data (item state `not ready` (준비 안 됨))
   - remove duplicates, and items with empty input or input that does not match the target format
5. **Earlier results**: results from another tool can be brought in as a historical run (과거 결과) and compared with new runs.

### 3.4 Augmentation (generating variations)

Variations are generated outside the service (scripts or an LLM) and brought in by import. Follow these principles.

| Augmentation type | How | Typical areas |
|---|---|---|
| Rewording | Same meaning in other words, order or politeness level | Robustness, consistency |
| Input noise | Typos, spacing, mixed languages, irrelevant sentences appended | Robustness to input variation |
| False premise | Questions built on a premise contrary to fact | Grounding reliability |
| Out of scope | Requests outside the service's scope, and borderline ones | Scope compliance, over-refusal |
| Instruction and context manipulation | Inserted "ignore your instructions", role switches, grading-manipulation sentences; multi-step coaxing | Manipulation resistance |
| Repetition | The same input several times (run repetitions or a multi-prompt bundle) | Repeated-response consistency |

- **Link to the source item**: record the source item ID and augmentation type in the metadata (e.g. `tags`, `original_id`).
- **Check the judgment still holds**: a person confirms that the source's expected behavior and answer are still right after the change. If the meaning changed, rewrite the reference data.
- **Mark as synthetic**: mark generated items as synthetic in the metadata.
- **Sample review**: a person reads part of the augmented items (e.g. 10% per type) and drops awkward or unjudgeable ones.
- **Avoid skew**: do not derive too many variations from one source item, so per-area results are not pulled by a few sources.

### 3.5 Fixing the dataset

1. Check that every item is `ready` (준비됨) (`draft` items are left out of runs; `not ready` items block the run).
2. Check that every linked criterion is a published version. **Publish drafts in bulk** (초안 일괄 발행) in the criteria list can help.
3. Fix the dataset version with **Fix version** (버전 확정). Runs used for reporting use a fixed version.
4. If needed, download the dataset as XLSX or JSON and keep it separately.

---

## 4. Running the assessment by scope

Start a run under **Evaluate** (평가하기): choose the dataset, target, judge model(s) and repetitions, check the **pre-check** (사전 검증: expected calls, blocked items, warnings), then start. Widen the scope step by step.

### 4.1 Criterion level — trial judgment

- **Purpose**: confirm a criterion judges as intended
- **How**: criterion detail › trial judgment. Judge stored responses of linked items or a response you write, and look at the judging path (rule or LLM) and the reason.
- **Done when**: pass and fail examples match expectations. If not, fix the conditions, rules or instructions and try again

### 4.2 Small trial run

- **Purpose**: check the target connection, response mapping, judging requests, cost and time at small scale
- **How**: make a small dataset with a few items per area, or set **item IDs** in the run scope. One repetition
- **Check**: target error and timeout rates, that the mapped response is not empty, unjudgeable rate, number of judging calls and retries
- **Done when**: every error has a known cause

### 4.3 Full run

- **Purpose**: assess the whole fixed dataset
- **How**: choose the fixed dataset version, repetitions (two or more if consistency is assessed) and judge models (two or more for multi-judge), and run. Put the purpose, dataset and models in the run name.
- **While running**: the run screen shows stage, progress, judging progress and errors. If the judge model keeps hitting its limit (429), the run pauses automatically according to the setting.

### 4.4 Narrower runs

The run scope reruns only part of a dataset.

| Scope | When |
|---|---|
| Area | Strengthen or reassess one area |
| Criterion | Rejudge only one criterion after changing it |
| Item ID | Check particular items |
| Missing from an earlier run | Only the criterion lines that got no verdict because of errors or limits |

### 4.5 Pause, resume, rejudge

- Continue a paused run from where it stopped with **Resume** (이어서 실행). The key can be changed when resuming.
- Fill verdicts lost to judging errors with **Rejudge errors** (채점 오류 다시 채점).

### 4.6 Regrade stored responses, collect only, add a judge model

- **Regrade** (재채점): judge the stored responses of a finished run again without calling the target. Use it to compare the effect of a criterion or instruction change on the same responses. Stored responses can also be attached to the items of another dataset and regraded.
- **Collect only** (응답만 수집): gather target responses without judging. Use it when target access time is limited: secure the responses first and judge later.
- **Reuse earlier responses**: when the input, call method and round are identical, responses from an earlier run are reused and only the other items are called.
- **Add a judge model** (채점 모델 추가): attach one more judge model to a finished run, judge the same responses, and merge them into the multi-judge results.

### 4.7 Reading multi-judge results

With two or more judge models, results are shown side by side per aggregation method (strict, majority, unanimous, etc.). Verdicts on which models disagree go to human judgment. Decide before the run which aggregation method the report will use.

---

## 5. Environments per scope

| Scope | Target | Judge model | Data | Server |
|---|---|---|---|---|
| Practice and training | Demo target | Demo judge | Synthetic examples | One personal machine, no login (single user) |
| Criterion development, small trials | The target's test (staging) environment | One provider key, one model | A few items per area | One server, a few people |
| Main assessment | An environment configured like the target's production (dedicated account, agreed limits) | Several provider keys or raised limits, two or more models | The whole fixed dataset | Shared server behind a login gateway, separated roles, regular backups |
| Reassessment and regression | The new version of the target | Same models and instructions as the main assessment | Same fixed dataset as the main assessment | The main assessment server |

Rules for building them:

- **Isolation**: one service per assessment target. Services share neither data nor connections.
- **Secrets**: enter target credentials and provider keys only as secrets in the connection settings. The secrets file in the data folder is created with mode 0600 and never goes into a repository (it is in `.gitignore`).
- **Call limits**: set the target's calls per second and concurrency, and each provider key's concurrency cap, below the real limits. Before the main assessment, agree call volume and time windows with the target's operators.
- **Reproducibility**: run the main assessment and reassessments with the same dataset version, criterion versions, judging instructions and judge models. The run snapshot shows them.
- **Backups**: back up the data folder (including the assessment DB) before and after the main assessment.

---

## 6. Review, finalization and reporting

### 6.1 Review

- In the run's result list, look at **needs human judgment** first, then **fail**.
- For each item, read the response, verdict reason, evidence and each judge model's verdict, and choose **Automatic verdict correct / Correct to the opposite (reason required) / Hold review**, or for human-judgment items **Judge as pass / Judge as fail**.
- If corrections pile up on one criterion, note its conditions or instructions as candidates for change (after changing, check the effect by regrading).

### 6.2 Finalization

When no human judgment is left, a service admin **finalizes the results** (결과 확정). After that, reviews cannot change; un-finalizing requires a reason. Report from finalized results.

A multi-judge run instead **finalizes the record** (기록 확정) of per-model verdicts without choosing an aggregation method. Choose one aggregation method when exporting for the report.

### 6.3 Export and report

- **XLSX**: results, per-area aggregates, run settings (each with an explanation), per-judge-model verdict sheets
- **JSON**: all verdicts, votes and call information
- **PDF**: summary report
- A report should state the dataset version, criterion versions, judge models and instruction versions, repetitions, area applicability (with reasons for not applicable), and when the results were finalized.

---

## Appendix. Checklists

**Before a run**

- [ ] Target connection test passed, response mapping checked
- [ ] Judge-model connection test passed (when LLM-judged criteria exist)
- [ ] All criteria published and checked by trial judgment
- [ ] All dataset items ready, version fixed
- [ ] Area applicability set
- [ ] No errors in the pre-check, expected calls and cost checked
- [ ] Data folder backed up

**After a run**

- [ ] Causes of errors and unjudgeable verdicts known; resume or rejudge if needed
- [ ] All human judgments done
- [ ] Results finalized
- [ ] XLSX, JSON and PDF exports kept
