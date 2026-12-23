import { randomInt } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { database } from "../../backend/src/config/database.js";
import { hashPassword } from "../../backend/src/utils/password.js";
import {
  actor,
  apiFarmerWithProfile,
  apiProviderWithProfile,
  clearRateLimits,
  closeDatabase,
  createDepartmentUser,
  files,
  password,
  uniqueMobile,
  uniqueUsername,
} from "./helpers";

/**
 * M4 end to end (plan §16), with the fake payment gateway: a farmer searches (list and map) and
 * books; the provider sees the request in the bell and accepts; the farmer pays the advance; the
 * provider assigns an operator; the operator starts and submits the work; the farmer confirms and
 * pays the balance. The cash variant settles with cash recorded by the provider and confirmed by
 * the farmer. Each scenario gets its own provider at a random spot, so leftovers from earlier runs
 * never appear in its search.
 */

// Each scenario registers a farmer and a provider through the API; reset the per-IP registration
// limit around this spec so it neither runs into nor uses up the budget of the other specs.
test.beforeAll(async () => {
  await clearRateLimits();
});
test.afterAll(async () => {
  await clearRateLimits();
  await closeDatabase();
});

const istDate = (offsetDays: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
    new Date(Date.now() + offsetDays * 86_400_000),
  );

/** An APPROVED provider covering 5 km around a random point, one tractor ploughing at ₹1,000/acre, and an operator. */
async function listedProvider(categoryCode = "TRACTOR") {
  const account = await apiProviderWithProfile();
  const lat = 16.5 + randomInt(0, 2_000_000) / 1e6;
  const lng = 78.5 + randomInt(0, 2_000_000) / 1e6;
  const name = "E2E Agro " + randomInt(0, 1e8);
  const provider = await database.provider.update({
    where: {
      userId: (await database.user.findUniqueOrThrow({ where: { username: account.username } })).id,
    },
    data: {
      name,
      baseLatitude: lat,
      baseLongitude: lng,
      status: "APPROVED",
      approvedAt: new Date(),
      coverageMode: "RADIUS",
      coverageRadiusKm: 5,
      workingHours: {
        create: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
          weekday,
          startMinute: 360,
          endMinute: 1080,
        })),
      },
    },
  });
  const tractor = await database.serviceCategory.findUniqueOrThrow({
    where: { code: categoryCode },
  });
  const ploughing = await database.operation.findUniqueOrThrow({ where: { code: "PLOUGHING" } });
  const equipment = await database.equipment.create({
    data: {
      providerId: provider.id,
      categoryId: tractor.id,
      make: "Mahindra",
      model: "575",
      year: 2020,
      units: { create: [{ unitLabel: "Unit 1" }] },
      services: {
        create: [
          {
            operationId: ploughing.id,
            pricingBasis: "ACRE",
            ratePaise: 100_000,
            workRateAcresPerHour: 1,
          },
        ],
      },
    },
  });
  // The operator signs in with the shared test password (no temporary password to change).
  const role = await database.role.findUniqueOrThrow({ where: { code: "OPERATOR" } });
  const operatorUsername = uniqueUsername("e2e_op");
  const operatorName = "Venkat " + randomInt(0, 1e6);
  await database.user.create({
    data: {
      username: operatorUsername,
      passwordHash: await hashPassword(password),
      mobile: uniqueMobile(),
      roles: { create: { roleId: role.id } },
      onboarding: { create: { roleId: role.id, status: "COMPLETED", completedAt: new Date() } },
      operator: {
        create: {
          providerId: provider.id,
          fullName: operatorName,
          equipment: { create: [{ equipmentId: equipment.id }] },
        },
      },
    },
  });
  return { username: account.username, name, lat, lng, operatorUsername, operatorName };
}
type Provider = Awaited<ReturnType<typeof listedProvider>>;

/** A farmer with a 2.5-acre plot about 1 km from the provider. */
async function farmerNear(provider: Provider) {
  const farmer = await apiFarmerWithProfile();
  const village = await database.village.findFirstOrThrow({
    where: { mandal: { district: { lgdCode: "T001" } } },
    orderBy: { lgdCode: "asc" },
  });
  const paddy = await database.crop.findFirstOrThrow({ where: { code: "PADDY" } });
  const plot = await farmer.api.post("farmers/me/plots", {
    headers: farmer.auth,
    data: {
      surveyNo: "E2E/" + randomInt(0, 1e6),
      extentAcres: 2.5,
      villageId: village.id,
      latitude: Number((provider.lat + 0.009).toFixed(6)),
      longitude: Number(provider.lng.toFixed(6)),
      crops: [{ cropId: paddy.id, season: "KHARIF", year: new Date().getFullYear() }],
    },
  });
  expect(plot.status()).toBe(201);
  return farmer.username;
}

/** Farmer: search (list, then a look at the map), open the provider, calculate and send the request. */
async function searchAndBook(
  page: Page,
  provider: Provider,
  mode: "ONLINE_ADVANCE" | "CASH_ON_COMPLETION",
) {
  await page.goto("/farmer/search");
  await page.getByLabel("Work", { exact: true }).selectOption({ label: "Ploughing" });
  await page.getByLabel("Date", { exact: true }).fill(istDate(3));
  await page.getByLabel("Time of day", { exact: true }).selectOption("MORNING");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const details = page.getByRole("link", { name: "View details of " + provider.name });
  await expect(details).toBeVisible();
  // The map view shows the same results; the list is the way in.
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(page.getByRole("button", { name: "Map", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "List", exact: true }).click();
  await details.click();

  await page.getByLabel("How you will pay").selectOption(mode);
  await page.getByRole("button", { name: "Calculate" }).click();
  await page.getByRole("link", { name: "Request booking" }).click();
  await expect(page.getByRole("heading", { name: "Request a booking" })).toBeVisible();
  await page.getByRole("button", { name: /Send request/ }).click();
  await expect(page).toHaveURL(/\/farmer\/bookings\/[0-9a-f-]{36}$/);
  return page.url().split("/").pop()!;
}

/** Provider: the request arrives in the bell; accept it, and later assign the operator. */
async function providerAccepts(page: Page, bookingId: string) {
  await page.getByRole("button", { name: /Notifications/ }).click();
  await page.getByText("New booking request").first().click();
  await expect(page).toHaveURL(new RegExp("/provider/bookings/" + bookingId));
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Accept request" }).click();
  await expect(page.getByRole("alertdialog")).toBeHidden();
}
async function providerAssigns(page: Page, bookingId: string, operatorName: string) {
  await page.goto("/provider/bookings/" + bookingId);
  await page.getByRole("button", { name: "Assign operator" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByLabel("Operator").selectOption({ label: operatorName });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Scheduled\. Reminders come/)).toBeVisible();
}
/** The farmer's booking page shows the code for whoever works the job (only the farmer's own screen does). */
async function farmerShowsCode(page: Page, bookingId: string) {
  await page.goto("/farmer/bookings/" + bookingId);
  await page.getByRole("button", { name: "Show the code" }).click();
  const code = (await page.locator(".job-code-value").textContent())?.trim() ?? "";
  expect(code).toMatch(/^\d{6}$/);
  return code;
}
/**
 * The crew (the operator, or the provider on their own page): on the day (moved to today in the
 * database), start the job with the farmer's start code, then close it with 2.5 acres, before and
 * after photos and the farmer's completion code.
 */
async function crewWorks(
  page: Page,
  farmerPage: Page,
  bookingId: string,
  path = "/operator/jobs/",
) {
  await database.booking.update({
    where: { id: bookingId },
    data: { preferredDate: new Date(istDate(0) + "T00:00:00Z") },
  });
  await page.goto(path + bookingId);
  await page.getByRole("button", { name: "Start job" }).click();
  const start = page.getByRole("alertdialog");
  // A wrong code is refused with a clear message and the job stays scheduled.
  const startCode = await farmerShowsCode(farmerPage, bookingId);
  await start.getByLabel("Code from the farmer").fill(startCode === "000000" ? "000001" : "000000");
  await start.getByRole("button", { name: "Start job" }).click();
  await expect(start.getByText(/That code is not correct/)).toBeVisible();
  await start.getByLabel("Code from the farmer").fill(startCode);
  await start.getByRole("button", { name: "Start job" }).click();
  await page.getByRole("button", { name: "Submit work done" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByLabel("Area worked (acres)")).toHaveValue("2.5");
  await expect(dialog.getByText(/Upload geo-tagged photos only/).first()).toBeVisible();
  await dialog.getByLabel("Photos before the work").setInputFiles(files.photo);
  await dialog.getByLabel("Photos after the work").setInputFiles(files.photo);
  await expect(dialog.getByRole("img")).toHaveCount(2);
  await dialog
    .getByLabel("Code from the farmer")
    .fill(await farmerShowsCode(farmerPage, bookingId));
  await dialog.getByRole("button", { name: "Submit work done" }).click();
  await expect(page.getByText("2.5 acres", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Job photos" })).toBeVisible();
}
async function farmerConfirmsWork(page: Page, bookingId: string, balance: string) {
  await page.goto("/farmer/bookings/" + bookingId);
  await expect(page.getByRole("heading", { name: "Final bill" })).toBeVisible();
  await page.getByRole("button", { name: "Confirm work done" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText(new RegExp("a balance of " + balance + " is due"))).toBeVisible();
  await dialog.getByRole("button", { name: "Confirm work done" }).click();
  await expect(page.getByText(/Pay the balance online, or in cash/)).toBeVisible();
}

test("online: search, book, accept, pay the advance, assign, work, confirm and pay the balance", async ({
  browser,
}) => {
  const provider = await listedProvider();
  const farmerUsername = await farmerNear(provider);
  const farmer = await actor(browser, farmerUsername);
  const bookingId = await searchAndBook(farmer.page, provider, "ONLINE_ADVANCE");

  const seller = await actor(browser, provider.username);
  await providerAccepts(seller.page, bookingId);

  await farmer.page.reload();
  await farmer.page.getByRole("button", { name: "Pay advance ₹750" }).click();
  await expect(farmer.page.getByText("Confirmed. Contact details are shown below.")).toBeVisible();

  await providerAssigns(seller.page, bookingId, provider.operatorName);
  const operator = await actor(browser, provider.operatorUsername);
  await crewWorks(operator.page, farmer.page, bookingId);

  await farmerConfirmsWork(farmer.page, bookingId, "₹1,750");
  await farmer.page.getByRole("button", { name: "Pay balance ₹1,750" }).click();
  await expect(farmer.page.getByText("Completed and paid. Thank you.")).toBeVisible();

  // The money pages show it: the farmer's history and the provider's earnings.
  await farmer.page.goto("/farmer/payments");
  await expect(farmer.page.getByText("Balance paid online · UPI")).toBeVisible();
  await expect(farmer.page.getByText("Advance paid online · UPI")).toBeVisible();
  await seller.page.goto("/provider/earnings");
  await expect(seller.page.getByText("₹2,500 online")).toBeVisible();
  for (const a of [farmer, seller, operator]) await a.context.close();
});

test("cash: the provider records the cash and the farmer confirms it", async ({ browser }) => {
  const provider = await listedProvider();
  const farmerUsername = await farmerNear(provider);
  const farmer = await actor(browser, farmerUsername);
  const bookingId = await searchAndBook(farmer.page, provider, "CASH_ON_COMPLETION");

  const seller = await actor(browser, provider.username);
  await providerAccepts(seller.page, bookingId);
  await providerAssigns(seller.page, bookingId, provider.operatorName);
  // The provider works this one from their own booking page: the same codes and photos apply.
  await crewWorks(seller.page, farmer.page, bookingId, "/provider/bookings/");
  await farmerConfirmsWork(farmer.page, bookingId, "₹2,500");

  await seller.page.goto("/provider/bookings/" + bookingId);
  await seller.page.getByRole("button", { name: "Record cash received" }).click();
  await seller.page
    .getByRole("alertdialog")
    .getByRole("button", { name: "I received ₹2,500" })
    .click();
  await expect(
    seller.page.getByText("Cash recorded. Waiting for the farmer to confirm it."),
  ).toBeVisible();

  await farmer.page.reload();
  await farmer.page.getByRole("button", { name: "Confirm cash paid" }).click();
  await farmer.page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Confirm cash paid" })
    .click();
  await expect(farmer.page.getByText("Completed and paid. Thank you.")).toBeVisible();
  for (const a of [farmer, seller]) await a.context.close();
});

test("an administrator's new cancellation rule decides the farmer's refund", async ({
  browser,
}) => {
  // A category of its own, so the rule touches nothing else in the shared test database.
  const suffix = String(randomInt(0, 1e8));
  const ploughing = await database.operation.findUniqueOrThrow({ where: { code: "PLOUGHING" } });
  const category = await database.serviceCategory.create({
    data: {
      code: "E2E_" + suffix,
      nameEn: "E2E Tillers " + suffix,
      nameTe: "E2E Tillers " + suffix,
      sortOrder: 999,
      operations: { create: [{ operationId: ploughing.id }] },
    },
  });

  // The administrator publishes: 500 h or more 100%, 6 h or more 40%, under 6 h nothing.
  const admin = await actor(browser, await createDepartmentUser("STATE_ADMIN", "STATE"));
  await admin.page.goto("/admin/settings/cancellation");
  const form = admin.page.getByRole("region", { name: "Publish a new version" });
  await form.getByLabel("Equipment category").selectOption({ label: category.nameEn });
  await form.getByLabel("Tier 1: hours before the slot").fill("500");
  await form.getByLabel("Tier 2: refund %").fill("40");
  await form.getByRole("button", { name: "Publish rule" }).click();
  const confirm = admin.page.getByRole("alertdialog");
  await expect(confirm).toContainText("500 h or more: 100% · 6 h or more: 40% · under 6 h: 0%");
  await confirm.getByRole("button", { name: "Publish rule" }).click();
  await expect(
    admin.page.getByText("Rule published.").or(admin.page.getByRole("status")),
  ).toBeVisible();

  // A booking about three days out, in that category, carries the new terms.
  const provider = await listedProvider(category.code);
  const farmer = await actor(browser, await farmerNear(provider));
  const bookingId = await searchAndBook(farmer.page, provider, "ONLINE_ADVANCE");
  await expect(
    farmer.page.getByText("500 h or more: 100% · 6 h or more: 40% · under 6 h: 0%").first(),
  ).toBeVisible();
  const seller = await actor(browser, provider.username);
  await providerAccepts(seller.page, bookingId);
  await farmer.page.reload();
  await farmer.page.getByRole("button", { name: "Pay advance ₹750" }).click();
  await expect(farmer.page.getByText("Confirmed. Contact details are shown below.")).toBeVisible();

  // Cancelling under 500 h before the slot refunds 40% of the ₹750 advance.
  await farmer.page.getByRole("button", { name: "Cancel booking" }).click();
  const dialog = farmer.page.getByRole("alertdialog");
  await dialog.getByLabel("Reason").fill("Rain expected; postponing the work");
  await dialog.getByRole("button", { name: "Cancel booking" }).click();
  await expect(
    farmer.page.getByRole("listitem").filter({ hasText: "Refund on cancellation" }),
  ).toContainText("₹300");
  const row = await database.booking.findUniqueOrThrow({ where: { id: bookingId } });
  expect(row.status).toBe("CANCELLED");
  for (const a of [admin, farmer, seller]) await a.context.close();
});
