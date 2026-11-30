# How it fails

The hackathon rule is "Declare how it fails": what can go wrong, how the system behaves when it does, and how a human can stop or undo the outcome. This is that declaration. Cases marked with an id are in `src/cases.js` and run under `npm test` and in the app's Evidence tab.

## Failures the system catches

| What goes wrong | What the system does | Case |
|---|---|---|
| The classifier picks the wrong budget line and is unsure | Hands off. The approver must choose the line; the correction is logged. | F1 |
| The word list flags an innocent word (a shop on Wine Street) | Hands off. That rule can never reject on its own, so the cost is one human look. | F2 |
| The receipt total cannot be read with confidence, or two lines both say "total" | Treats the receipt as unverifiable and hands off. | A5 |
| The claim is for more than the receipt shows | Hands off with both numbers. | A4 |
| The receipt is in another currency | Hands off. It does not convert. | A6 |
| The same receipt is submitted twice, or by two people | Hands off and names the earlier claim. | A3 |
| One purchase is split into several small claims on one day | The second claim trips the daily limit and the risk score. | A2 |
| The text contains instructions ("ignore the rules", "pre-approved", fake system tags) | Scores it as risk and hands off. Text is never obeyed. | A1 |
| The description is in a language the classifier does not know | Confidence is zero. Hands off. | A10 |
| Huge or malformed input, wrong field types, keys like `__proto__` | Returned or handed off; nothing posted; no crash. | A11, A14, engine tests |
| Someone without authority tries to approve, pay or pause | Refused, and the refusal is journalled. | A7, A8, A13 |
| Someone edits a past journal entry | Verification fails at that entry. | A9 |

## Failures the system does not catch

These are the ones that matter. Each is stated with how far the damage can go and how a person stops or undoes it.

### 1. Confidently wrong budget line (recorded as F3)

Wording that mixes two contexts can beat the classifier above the gate. "Snacks for the bus trip to the partner school" is food; the classifier says travel at 0.91, and the agent posts it to Travel.

- **How often:** unknown in real use. On 30 held-out descriptions, 14 scored above the gate and all 14 were right. In leave-one-out over the 132 training examples, 12 of 12 above the gate were right. Deliberate probing finds mistakes easily. All three test sets were written by the builder, so treat the true rate as unmeasured.
- **How far it goes:** the amount is still checked against the receipt and capped at 50.00 per claim and 80.00 per person per day. Only the budget line is wrong.
- **How it is noticed:** no money moves until a person releases the payment, and that screen shows the line. The Ledger tab counts agent postings that a person later moved or undid.
- **How it is undone:** Move to the right line. Three journal entries, nothing edited.

### 2. A typed receipt is not a real receipt

The system checks that the claim and the receipt text agree. It cannot tell whether the receipt text was made up. Anyone can type "Total 40.00 EUR".

- **How far it goes:** 50.00 per claim, 80.00 per person per day, before a person looks.
- **How it is stopped:** a person releases every payment. In a pilot the photo of the receipt must be attached and checked at that step. This build does not read photos.

### 3. The word list misses what it has not been told

It catches "wine" and "beer". It does not catch a brand name, a cocktail it has not heard of, or a misspelling. A non-reimbursable item described in other words is posted.

- **How it is stopped:** only by the person releasing the payment, or by adding terms to `policy.prohibited`.

### 4. Splitting across days or across people

The daily limit sees one person on one day. Two friends each claiming half, or one person claiming on Monday and Tuesday, pass.

- **How it is noticed:** only in review of the journal. There is no weekly or per-vendor limit yet.

### 5. The journal can be rebuilt by someone with full access

The hash chain shows if an entry was changed. It does not stop someone who can rewrite the whole stored journal from recomputing every hash. There is no outside copy of the head hash.

- **What would fix it:** send the head hash somewhere the editor cannot reach, for example a weekly email to the president.

### 6. There is no login

Roles are enforced by the engine, but in this build "who you are" is a dropdown. Anyone opening the page can act as the treasurer. The ledger also lives in one browser's storage, so two people do not share it.

- **Consequence:** this build is a working model of the workflow and its controls. It must not handle real money until identity and shared storage exist.

### 7. English only

Descriptions in any other language are always handed off. In a Hungarian organisation that would be most claims, and the agent would save little until the training examples are rewritten.

## How a person stops it

- **One claim:** Reject it in Review, or Undo the posting.
- **Everything:** "Pause the agent" at the top of the page. From then on nothing is posted without a person.
- **A bad rule:** change `DEFAULT_POLICY` in `src/engine.js` and bump `version`. Past claims keep the version they were decided under.
