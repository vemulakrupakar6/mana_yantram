# Telugu strings for department review

All Telugu text added in Milestone 3 is best effort and needs confirmation by the department.

- `frontend/src/locales/te.json`: every key added for Milestone 3 (account deactivation, forced password change, user administration, geography labels, add-role card, pagination).
- `backend/prisma/data/geo.sample.csv`: sample district, mandal and village names (placeholders only; replace with the real LGD import).

Later phases will add the seed names for document types, service categories, operations and crops (see the plan, section 5.4).

Phase 2 additions:

- `backend/prisma/masters-data.ts`: Telugu names for document types, service categories, operations and crops.
- `frontend/src/locales/te.json`: file upload, photo, location and geolocation messages.

Phase 3 additions:

- `frontend/src/locales/te.json`: farmer profile, plot, crop season, assisted registration and consent wording (including the assisted-consent sentence the agent confirms).

Phase 4 additions:

- `frontend/src/locales/te.json`: provider status names and messages, provider types, checklist items, document review states, bank and profile wording.

Phase 5 additions:

- `frontend/src/locales/te.json`: equipment, unit, capacity, pricing basis, travel charge and rate card wording.

Phase 6 additions:

- `frontend/src/locales/te.json`: weekday names, coverage and working-hours wording, operator management, availability blocks.

Phase 7 additions:

- `frontend/src/locales/te.json`: submission and confirmation messages, verification actions and history, officer queue and review screen wording, approve/return/reject/suspend/blacklist/reinstate dialogs.

Phase 8 additions:

- `frontend/src/locales/te.json`: `changesSaved` ("Changes saved.").
- Strings introduced in Phases 3 to 7 are all in `te.json` next to their English text; the file is the complete list for review (the locale test guarantees both files hold the same keys).

Phase 9 additions:

- `frontend/src/locales/te.json`: rate cap settings page, enforcement switch and confirmation wording, cap table headings, add-cap messages, and the two hints shown beside the rate field (`capHintDistrict`, `capHintStatewide`).

## Milestone 4

Phase P0 (foundations) additions:

- `frontend/src/locales/te.json`: notification bell wording and the title and body of every notification event (`notif_<EVENT>_title`, `notif_<EVENT>_body`), settings tab names, cancellation rule wording (tiers, scopes, statuses, publish and switch-off dialogs, refund calculator) and booking settings labels, groups, hints and validation messages.
- `backend/prisma/masters-data.ts`: Telugu names for the provider rejection reasons.

Phase P1 (search, pricing and map) additions:

- `frontend/src/locales/te.json`: the farmer search form (plot, work, machine type, date, time-of-day slots, area, filters, sort orders, list/map toggle), result cards (distance, rate per unit, estimated quantity, time window), map labels and fallbacks, service detail sections (machine, rates, travel charges, coverage, working hours), the price calculator and price breakdown lines (work, minimum charge, travel, adjustment, chemical, platform fee, tax, total, advance and cash wording), and the cancellation refund line.
- Please check in particular: `slot_MORNING` / `slot_AFTERNOON` (the 1 pm split), `advanceDue`, `payOnCompletion`, `estimateForDerived` and `estimateNote`, which carry money and commitment wording.
- Map base-layer labels come from OpenFreeMap tiles and are not translated by us; whether Telugu place names render depends on the tile fonts (see the implementation plan §7 spike).

Phase P2 (booking requests, acceptance, rejection, cancellation) additions:

- `frontend/src/locales/te.json`: booking status names (`bkStatus_*`), who did what (`bkActor_*`, `bkEvent_*`), list tabs and empty states (`bkBucket_*`, `bkNone_*`), the request review page, chemical/input choices (`bkChemical_*`), the "what happens next" lines (`bkNext_*`), the farmer's cancel and find-other-providers flow, the provider's accept dialog (price adjustment, unit, note), decline dialog and cancel dialog (weather waiver), and the booking error messages (`err*`).
- Please check in particular, because they carry money, deadlines or commitments: `bkPriceMayChange`, `bkPriceEstimate`, `bkCancelFree`, `bkCancelTerms`, `bkProviderCancelIntro`, `bkWeather`, `bkAdjustmentHint`, `bkAcceptOnline`, `bkAcceptCash`, `bkAfterSendOnline`, `bkAfterSendCash` and `bkNext_AWAITING_ADVANCE_farmer` (its second sentence goes away when online payment ships in P3).

Phase P3 (Razorpay advance payment and refunds) additions:

- `frontend/src/locales/te.json`: the pay button and its progress lines (`payAdvanceNow`, `payStarting`, `payChecking`), payment outcomes (`payFailedTryAgain`, `payPending`, `payLate`), the payments-and-refunds section (`bkPayments`, `bkPaid_*`, `payMethod_*`, `bkRefundReason_*`, `bkRefundStatus_*`, `bkRefundTiming`), new timeline entries (`bkEvent_latePayment`, `bkEvent_refundProcessed`, `bkEvent_refundFailed`) and payment errors (`errPayment*`). `bkNext_AWAITING_ADVANCE_farmer` was reworded.
- Please check in particular, because a farmer may act on them with money: `payPending` ("do not pay again"), `payLate`, `errPaymentSignatureInvalid`, `bkRefundTiming` (5–7 working days) and `bkRefundStatus_FAILED`.

Phase P4 (scheduling: operator assignment, reschedule, calendar, operator jobs) additions:

- `frontend/src/locales/te.json`: menu items (`calendar`, `myJobs`), the assign dialog (`bkAssign*`, `bkReassign`, `bkChooseCrew`, `bkSelfOperated`, `bkBusy`, `bkUnitCurrent`, `bkNoOperators`), who works the job (`bkCrew*`), the request-another-date dialog and panel (`bkMove*`), new "what happens next" lines (`bkNext_CONFIRMED_provider`, `bkNext_SCHEDULED`), new timeline entries (`bkEvent_reassign` reworded, `bkEvent_reschedule*`), the provider calendar (`cal*`), the operator's job pages (`jobs*`, `jobNotFound`) and scheduling errors (`errReschedule*`, `errTooLateToReschedule`, `errOperatorHasJobs`, `errUnitHasBookings`, `errEquipmentHasBookings`, `errNoReservation`).
- Please check in particular, because they carry commitments or money: `bkMoveWeather` (a later cancellation becomes free), `bkMoveIntro_FARMER` / `bkMoveIntro_PROVIDER` (nothing changes until the other side agrees), `bkMoveAnswerBy`, `errRescheduleLimit` and `bkNext_SCHEDULED` (when reminders arrive).

Phase P5 (completion, balance and cash, payment history, earnings, booking monitor) additions:

- `frontend/src/locales/te.json`: the start-job confirmation (`bkStartJob`, `bkStartTitle`, `bkStartText`, `bkStartsOn`), the submit-work dialog (`bkSubmitWork*`, `bkActual*`, `bkWorkRemarks`, `bkCrewRemarks`), the final bill (`bkFinalBill`, `bkWorkDone`, `bkWorkBooked`, `bkWorkSubmittedAt`, `bkFinalTotal`, `bkPaidOnline`, `bkCashRecorded`, `bkCashConfirmed`, `bkBalanceDue`, `bkRefundDue`, `bkAutoCompleteAt`, `bkDisputeReason`), the farmer's confirm and dispute dialogs (`bkConfirmWork*`, `bkDispute*`, `bkConfirmCash*`, `bkDisputeCash*`), the provider's cash dialog (`bkRecordCash*`), `payBalanceNow`, new "what happens next" lines (`bkNext_IN_PROGRESS`, `bkNext_WORK_SUBMITTED_*`, `bkNext_BALANCE_DUE_*`, `bkNext_CASH_RECORDED_*`, `bkNext_COMPLETED_REFUND`, `bkNext_CLOSED`, `bkNext_DISPUTED`), new timeline entries (`bkEvent_disputeCash`, `bkEvent_cashRecorded`, `bkEvent_cashConfirmed`, `bkEvent_balancePaid`), the payment history page (`payHistory*`), the earnings page (`earn*`), the booking monitor (`adminBk*`, `bkNumber`, `bkStatusLabel`) and two errors (`errTooEarlyToStart`, `errCashNotAllowed`).
- Please check in particular, because they carry money or commitments: `bkConfirmWorkDue`, `bkConfirmWorkRefund`, `bkConfirmCashText` ("confirm only if you paid it"), `bkDisputeCashText`, `bkRecordCashText`, `bkAutoCompleteAt` (the booking completes on its own), `bkNext_BALANCE_DUE_farmer` and `earnNet` ("your earnings", net of the platform fee).

Phase P6 (hardening) adds no new interface strings. The end-to-end tests exercise the English strings only; the Telugu versions of every Milestone 4 key listed above still need the department's review before go-live.

Master-data administration screens (Master data menu) additions:

- `frontend/src/locales/te.json`: tab names (`mastersTab*`), geography pages (`geo*`, `lgdCode`, `lgdCodeHint`, `breadcrumb`), the common master fields and messages (`master*`, `nameEnglish`, `nameTelugu`), the CSV import panel (`import*`), the category, operation, document, crop and reason pages (`categor*`, `operation*`, `document*`, `docScope*`, `crop*`, `reason*`, `requiresPilotLicence`) and five errors (`errLgdCodeTaken`, `errCodeTaken`, `errParentInactive`, `errProtectedMaster`, `errOperationInUse`).
- Please check in particular: `masterDeactivateBody` (what deactivating does), `importHelp` and `importDone` (what an import changes), and `errProtectedMaster`. These screens are for administrators only.

Job codes and photos additions (operators and providers):

- `frontend/src/locales/te.json`: the start-code dialog (`bkStartCode*`, `bkJobCode`, `bkJobCodeInvalid`), the close-job code and photo fields (`bkCompleteCodeHint`, `bkPhotosBeforeLabel`, `bkPhotosAfterLabel`, `bkGeoTagOnly`), the farmer's code panel (`bkOtpTitle_*`, `bkOtpText_*`, `bkOtpCodeLabel`, `bkOtpValidUntil`, `bkOtpIssued`, `bkOtpNotYet`, `bkOtpShow`, `bkOtpNew`), the job photo headings (`bkJobPhotos`, `bkPhotosBefore`, `bkPhotosAfter`) and two errors (`errOtpInvalid`, `errOtpNotActive`).
- Please check in particular: `bkGeoTagOnly` (tells the operator to upload geo-tagged photos only) and `errOtpNotActive` (tells the operator to ask the farmer for a new code).
