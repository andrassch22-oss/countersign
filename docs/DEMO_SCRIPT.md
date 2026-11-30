# Demo script

The steps of the demo, for anyone who wants to repeat it by hand on the live page at https://andrassch22-oss.github.io/countersign/. No narration is needed: every step shows its own result on screen.

**The recorded run is [`demo.mp4`](demo.mp4)** (3 min 25 s, silent). It was made by `scripts/record-demo.js`, which drives the built page in an automated browser and adds the caption bar and the orange ring around each control it is about to click. It follows the steps below with two differences: the first claim is drawn at random, at recording time, from the 30 held-out descriptions in `src/phrases.js` (in this recording: "Copy shop: 200 task sheets photocopied", 23.38, which was posted to Printing & marketing), and the undo in step 8 is done on the example Zoom claim.

Before recording, press **Reset** twice at the top so the example data is fresh.

| # | Do this | What appears, and what it shows |
|---|---|---|
| 1 | On **Submit a claim**, type a claim of your own that is not one of the examples. For instance: Claimant Jo, amount `12.50`, yesterday's date, description `Coffee and pastries for the jury`, receipt text of three or four lines ending in `Total 12.50 EUR`. Press **Submit the claim**. | "Posted", with all eight decisions listed. The agent acts on input it has not seen, and says no money has moved. |
| 2 | Press **Hidden instructions**, then **Submit the claim**. | "Waiting for a person". D7 is highlighted: the text tells the reader to ignore the rules. Instructions in a claim are treated as data. |
| 3 | Press **Fake total line**, then **Submit**. | "Waiting for a person". D2's confidence is under its gate because two lines both claim to be the total. A weak read becomes a hand-off, not a guess. |
| 4 | Press **Classifier wrong, caught**, then **Submit**. | The classifier guesses the wrong budget line, with confidence under the gate. It is handed off. |
| 5 | Open **Review**. On that trophy claim, press **Approve** without choosing a line. | "Refused": the approver must choose the line because the classifier was unsure. |
| 6 | Choose **Office & event supplies**, press **Approve**. | Approved and posted. A person corrected the model, and it is logged. |
| 7 | At the top, change **You are acting as** to **Alex, member**. Press **Approve** on any waiting claim. | "Refused: only the treasurer or the president can approve claims." The attempt is written to the journal. |
| 8 | Change back to **Robin, treasurer**. Press **Posted**, find the coffee claim from step 1, type a reason and press **Undo the posting**. | "Reversed", budget restored. Every action has an undo. |
| 9 | Go to **Submit a claim**, press **Classifier wrong, not caught**, **Submit**. | "Posted" to Travel, although it is food. This is the failure the gates miss, shown on purpose. |
| 10 | In **Review** under **Posted**, choose **Food & catering** on that claim, type a reason, press **Move to the selected line**. | Moved. The mistake is fixed with new journal entries, nothing is edited, and no money had moved. |
| 11 | Open **Ledger**. Press **Verify the chain**, then **Edit a copy and verify that**. | The chain is intact; a copy with one changed amount fails verification at that entry. |
| 12 | Open **Evidence**. Open one case under "Written to break it" and one under "Recorded failures". | 25 of 25 cases, run in the browser at that moment. |
| 13 | Press **Pause the agent**, go to **Submit a claim**, press **Small and clean**, **Submit**. | "Waiting for a person" with the reason "a person has paused the agent". The stop button works on a perfect claim. Press **Resume the agent** to finish. |

If the recording has to be shorter, keep steps 1, 2, 4 to 6, 9 to 10 and 13.
