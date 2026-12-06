"use client";

import { useRouter } from "next/navigation";
import { ApprovalDecisionForm } from "@/components/task/task-approval-banner";
import { useServerAction } from "@/components/toast";
import { decideApproval } from "@/lib/actions/approvals";
import type { ApprovalRound, TaskAttachment } from "@alhc/core/api/task-pane/model";
import { approverReviewFiles, type ReviewTaskDetails } from "@alhc/core/approver-review";
import { ApproverReview } from "./approver-review";
import { usePeopleDirectory } from "./title-text";
import { ReviewTaskDetails as ReviewTaskDetailsPanel } from "./review-task-details";

// The /approve/<task> page's client part. Nov 4 notes (batch 25, 159): this page is where an approver
// decides (the Inbox, reminders, and emails only link here). A round with files is the file next to the one
// decision panel (Dec 3 batch 47: Approve / Request changes, one message, pins on the file, Reject); a round
// with only text shows that text and the three decisions. Once sent, back to the task.
export function ApproverReviewPage(props: {
  taskId: string;
  requestId: string;
  round: ApprovalRound;
  attachments: TaskAttachment[];
  backHref: string;
  recipientName?: string | null;
  // Nov 8 note 167: the task's own details (no comments). The page builds this from the task it already loaded.
  details: ReviewTaskDetails;
  // Nov 10 batch 36: the task also has an external reviewer, so an approval stays here (the page then shows
  // "Send to …"); anything else goes back to the task as before.
  stayAfterApproval?: boolean;
}) {
  const router = useRouter();
  const [pending, run] = useServerAction();
  const { backHref, recipientName, details, stayAfterApproval = false, ...rest } = props;
  const directory = usePeopleDirectory();
  const assigneeFull = details.assigneeId ? (directory.find((p) => p.id === details.assigneeId)?.name ?? null) : null;
  const assigneeFirstName = assigneeFull ? assigneeFull.trim().split(" ")[0] || assigneeFull : null;
  const hasFiles = approverReviewFiles(rest.round, rest.attachments).length > 0;

  function decide(decision: "approved" | "changes_requested" | "rejected", note: string) {
    run(async () => {
      const result = await decideApproval(rest.requestId, decision, note || undefined);
      if (!result.error) {
        if (stayAfterApproval && decision === "approved") router.refresh();
        else router.push(backHref);
      }
      return result;
    });
  }

  const finalText = rest.round.finalText ? (
    <section className="rounded-lg border border-zinc-200 bg-white px-4 py-3" data-approve-final-text="">
      <h2 className="text-xs font-medium text-zinc-500">What you’re approving</h2>
      <p className="mt-1 whitespace-pre-wrap text-sm text-zinc-800">{rest.round.finalText}</p>
    </section>
  ) : null;

  if (!hasFiles) {
    return (
      <div className="mx-auto max-w-3xl space-y-4" data-approve-text-only="">
        <ReviewTaskDetailsPanel details={details} />
        {finalText}
        {/* Batch 44 (item 1): the decisions stay at the bottom of the screen however long the text is; batch 47:
            on their own clear surface. */}
        <div
          className="sticky bottom-0 z-10 rounded-[10px] border border-zinc-200 bg-white px-3.5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-10px_20px_-14px_rgba(24,24,27,0.35)]"
          data-approve-decide=""
        >
          <ApprovalDecisionForm idPrefix={`approve-${rest.taskId}`} pending={pending} recipientName={recipientName} onDecide={decide} />
        </div>
      </div>
    );
  }

  // Dec 3 batch 47 (notes 5, 8): the decision panel sits beside the file (under it on phones), never over it.
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <ApproverReview
        {...rest}
        variant="full"
        assigneeName={assigneeFirstName}
        intro={
          <>
            <ReviewTaskDetailsPanel details={details} />
            {finalText}
          </>
        }
        onDone={(decision) => (stayAfterApproval && decision === "approved" ? router.refresh() : router.push(backHref))}
      />
    </div>
  );
}
