import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { CalendarClock, Check, UserCog, X } from "lucide-react";
import {
  farmerBookingsApi,
  newIdempotencyKey,
  providerBookingsApi,
  type Booking,
  type FarmerBooking,
  type ProviderBooking,
} from "@/api/bookings.api";
import { slots, type Slot } from "@/api/search.api";
import { FormDialog } from "@/components/bookings/FormDialog";
import { useIstDateTime } from "@/components/bookings/BookingParts";
import { FormField, SelectField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorKey } from "@/features/auth/errors";
import { addDaysKey, dateKeyLabel, istToday } from "@/utils/ist";

type Side = "FARMER" | "PROVIDER";
type Updated<S extends Side> = S extends "FARMER" ? FarmerBooking : ProviderBooking;

/* ----------------------------------- crew ----------------------------------- */

/** "Operator" row for the facts list: who works the job, with a call link once confirmed. */
export function CrewFact({ booking, side }: { booking: Booking; side: Side }) {
  const { t } = useTranslation();
  const crew = booking.crew;
  const relevant = ["CONFIRMED", "SCHEDULED", "IN_PROGRESS", "WORK_SUBMITTED"].includes(
    booking.status,
  );
  if (!crew && !relevant) return null;
  return (
    <div>
      <dt>{t("bkCrew")}</dt>
      <dd>
        {!crew ? (
          <span className="muted">{t("bkCrewPending")}</span>
        ) : crew.operator ? (
          <>
            {crew.operator.name}
            {crew.operator.mobile && (
              <>
                {" · "}
                <a href={"tel:+91" + crew.operator.mobile}>{crew.operator.mobile}</a>
              </>
            )}
          </>
        ) : (
          t(side === "PROVIDER" ? "bkCrewSelfMine" : "bkCrewSelf")
        )}
      </dd>
    </div>
  );
}

/* ---------------------------------- assign ---------------------------------- */

/**
 * The provider puts an operator (or themselves) on the job and may move it to another unit.
 * Busy operators and units are shown but cannot be chosen; the server checks again on save.
 */
export function AssignDialog({
  booking,
  onDone,
}: {
  booking: ProviderBooking;
  onDone: (b: ProviderBooking) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [crew, setCrew] = useState<string | null>(null);
  const [unitId, setUnitId] = useState<string | null>(null);
  const [key, setKey] = useState(newIdempotencyKey);
  const options = useQuery({
    queryKey: ["assign-options", booking.id, booking.version],
    queryFn: ({ signal }) => providerBookingsApi.assignOptions(booking.id, signal),
    enabled: open,
  });
  const current = options.data?.current;
  const currentCrew = current ? (current.operatorId ?? (current.selfOperated ? "self" : "")) : "";
  const chosenCrew = crew ?? currentCrew;
  const chosenUnit = unitId ?? current?.unitId ?? "";
  const assign = useMutation({
    mutationFn: () =>
      providerBookingsApi.assign(
        booking.id,
        {
          ...(chosenCrew === "self" ? { selfOperated: true } : { operatorId: chosenCrew }),
          ...(chosenUnit && chosenUnit !== current?.unitId ? { unitId: chosenUnit } : {}),
        },
        key,
      ),
    onSuccess: (next) => {
      setOpen(false);
      onDone(next);
    },
    onError: () => setKey(newIdempotencyKey()),
  });
  const reassign = booking.allowedActions.includes("reassign");
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          assign.reset();
          setCrew(null);
          setUnitId(null);
        }
      }}
      trigger={
        <Button variant={reassign ? "outline" : "default"}>
          <UserCog aria-hidden="true" size={17} />
          {t(reassign ? "bkReassign" : "bkAssign")}
        </Button>
      }
      title={t("bkAssignTitle")}
      description={t("bkAssignIntro")}
      submitLabel={t("bkAssignConfirm")}
      busy={assign.isPending}
      canSubmit={Boolean(chosenCrew) && Boolean(chosenUnit)}
      error={
        assign.isError
          ? t(errorKey(assign.error))
          : options.isError
            ? t(errorKey(options.error))
            : undefined
      }
      onSubmit={() => assign.mutate()}
    >
      <FormField
        id="as-crew"
        label={t("bkCrew")}
        hint={options.data && options.data.operators.length === 0 ? t("bkNoOperators") : undefined}
      >
        <SelectField
          id="as-crew"
          value={chosenCrew}
          disabled={!options.data}
          onChange={(e) => setCrew(e.target.value)}
        >
          <option value="">{t("bkChooseCrew")}</option>
          <option value="self">{t("bkSelfOperated")}</option>
          {options.data?.operators.map((o) => (
            <option key={o.id} value={o.id} disabled={o.busy}>
              {o.fullName}
              {o.busy ? " · " + t("bkBusy") : ""}
            </option>
          ))}
        </SelectField>
      </FormField>
      <FormField id="as-unit" label={t("bkUnit")}>
        <SelectField
          id="as-unit"
          value={chosenUnit}
          disabled={!options.data}
          onChange={(e) => setUnitId(e.target.value)}
        >
          {options.data?.units.map((u) => {
            const isCurrent = u.id === current?.unitId;
            return (
              <option key={u.id} value={u.id} disabled={!u.free && !isCurrent}>
                {u.unitLabel}
                {u.registrationNo ? " · " + u.registrationNo : ""}
                {isCurrent ? " · " + t("bkUnitCurrent") : !u.free ? " · " + t("bkBusy") : ""}
              </option>
            );
          })}
        </SelectField>
      </FormField>
    </FormDialog>
  );
}

/* -------------------------------- reschedule -------------------------------- */

const request = (side: Side) =>
  side === "FARMER" ? farmerBookingsApi.requestReschedule : providerBookingsApi.requestReschedule;
const answer = (side: Side) =>
  side === "FARMER" ? farmerBookingsApi.respondReschedule : providerBookingsApi.respondReschedule;

/** Ask the other party to move the booking to another date and slot. */
export function RescheduleDialog<S extends Side>({
  booking,
  side,
  onDone,
}: {
  booking: Booking;
  side: S;
  onDone: (b: Updated<S>) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(() => addDaysKey(booking.request.date, 1));
  const [slot, setSlot] = useState<Slot>(booking.request.slot);
  const [reason, setReason] = useState("");
  const [weather, setWeather] = useState(false);
  const [key, setKey] = useState(newIdempotencyKey);
  const same = date === booking.request.date && slot === booking.request.slot;
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const send = useMutation({
    mutationFn: () =>
      request(side)(booking.id, { date, slot, reason: reason.trim(), weather }, key) as Promise<
        Updated<S>
      >,
    onSuccess: (next) => {
      setOpen(false);
      setReason("");
      setKey(newIdempotencyKey());
      onDone(next);
    },
    onError: () => setKey(newIdempotencyKey()),
  });
  const { max, accepted } = booking.reschedule;
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) send.reset();
      }}
      trigger={
        <Button variant="outline">
          <CalendarClock aria-hidden="true" size={17} />
          {t("bkMove")}
        </Button>
      }
      title={t("bkMoveTitle")}
      description={t("bkMoveIntro_" + side) + " " + t("bkMoveUsed", { n: accepted, max })}
      submitLabel={t("bkMoveSend")}
      busy={send.isPending}
      canSubmit={validDate && !same && reason.trim().length >= 3}
      error={send.isError ? t(errorKey(send.error)) : undefined}
      onSubmit={() => send.mutate()}
    >
      <FormField
        id="mv-date"
        label={t("bkMoveDate")}
        error={validDate && same ? t("bkMoveSame") : undefined}
      >
        <Input
          id="mv-date"
          type="date"
          min={addDaysKey(istToday(), 1)}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </FormField>
      <FormField id="mv-slot" label={t("bkMoveSlot")}>
        <SelectField id="mv-slot" value={slot} onChange={(e) => setSlot(e.target.value as Slot)}>
          {slots.map((s) => (
            <option key={s} value={s}>
              {t("slot_" + s)}
            </option>
          ))}
        </SelectField>
      </FormField>
      <FormField id="mv-reason" label={t("reason")}>
        <textarea
          id="mv-reason"
          className="input"
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </FormField>
      <label className="checkbox-row" htmlFor="mv-weather">
        <input
          id="mv-weather"
          type="checkbox"
          checked={weather}
          onChange={(e) => setWeather(e.target.checked)}
        />
        {t("bkMoveWeather")}
      </label>
    </FormDialog>
  );
}

/** The pending request to move the booking: who asked, from and to, and the answer buttons. */
export function ReschedulePanel<S extends Side>({
  booking,
  side,
  onDone,
}: {
  booking: Booking;
  side: S;
  onDone: (b: Updated<S>) => void;
}) {
  const { t, i18n } = useTranslation();
  const at = useIstDateTime();
  const [key, setKey] = useState(newIdempotencyKey);
  const pending = booking.reschedule.pending;
  const respond = useMutation({
    mutationFn: (accept: boolean) =>
      answer(side)(booking.id, pending!.id, { accept }, key) as Promise<Updated<S>>,
    onSuccess: (next) => {
      setKey(newIdempotencyKey());
      onDone(next);
    },
    onError: () => setKey(newIdempotencyKey()),
  });
  if (!pending) return null;
  const when = (w: { date: string; slot: Slot }) =>
    dateKeyLabel(w.date, i18n.language) + " · " + t("slot_" + w.slot);
  const canAnswer = booking.allowedActions.includes("respondReschedule");
  return (
    <section className="panel dashboard-section reschedule-panel" aria-labelledby="bk-move">
      <h2 id="bk-move">{t("bkMoveRequest")}</h2>
      <p role="status">
        {pending.mine ? t("bkMoveYouAsked") : t("bkMoveTheyAsked_" + pending.requestedBy)}
      </p>
      <dl className="account-facts">
        <div>
          <dt>{t("bkMoveFrom")}</dt>
          <dd>{when(pending.from)}</dd>
        </div>
        <div>
          <dt>{t("bkMoveTo")}</dt>
          <dd>
            <strong>{when(pending.to)}</strong>
            {pending.weather && <span className="muted"> · {t("bkMoveWeatherNote")}</span>}
          </dd>
        </div>
        <div>
          <dt>{t("reason")}</dt>
          <dd className="pre-wrap">{pending.reason}</dd>
        </div>
        <div>
          <dt>{t("bkMoveAnswerBy")}</dt>
          <dd>
            <time dateTime={pending.expiresAt}>{at(pending.expiresAt)}</time>
          </dd>
        </div>
      </dl>
      {canAnswer && (
        <div className="booking-actions">
          <Button
            onClick={() => respond.mutate(true)}
            disabled={respond.isPending}
            aria-busy={respond.isPending}
          >
            <Check aria-hidden="true" size={17} />
            {t("bkMoveAccept")}
          </Button>
          <Button
            variant="outline"
            onClick={() => respond.mutate(false)}
            disabled={respond.isPending}
          >
            <X aria-hidden="true" size={17} />
            {t("bkMoveDecline")}
          </Button>
        </div>
      )}
      {respond.isError && (
        <p className="form-alert" role="alert">
          {t(errorKey(respond.error))}
        </p>
      )}
    </section>
  );
}
