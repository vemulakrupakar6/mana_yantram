import { expect, test } from "@playwright/test";
import {
  actor,
  apiBase,
  closeDatabase,
  createDepartmentUser,
  deleteGeography,
  overflowsHorizontally,
  uniqueUsername,
} from "./helpers";

// A state administrator builds a district, mandal and village from the Master data screens, and
// the new places appear in the public drop-downs that farmers use.
const districtLgd = "E" + Math.floor(Math.random() * 1e8);
let admin: string;
test.beforeAll(async () => {
  admin = await createDepartmentUser("STATE_ADMIN", "STATE");
});
test.afterAll(async () => {
  await deleteGeography(districtLgd);
  await closeDatabase();
});

test("builds a district, a mandal and a village, and the farmer lists show them", async ({
  browser,
}) => {
  const suffix = uniqueUsername("x").slice(-6);
  const names = {
    district: "Master District " + suffix,
    mandal: "Master Mandal " + suffix,
    village: "Master Village " + suffix,
  };
  const { context, page } = await actor(browser, admin);
  await page.goto("/admin/masters");
  await expect(page).toHaveURL(/\/admin\/masters\/geography$/);
  await expect(page.getByRole("heading", { level: 1, name: "Districts" })).toBeVisible();

  const add = async (button: string, code: string, name: string) => {
    await page.getByRole("button", { name: button }).click();
    const form = page.getByRole("form", { name: button });
    await form.getByLabel("LGD code").fill(code);
    await form.getByLabel("Name (English)").fill(name);
    await form.getByLabel("Name (Telugu)").fill("పరీక్ష " + suffix);
    await form.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("cell", { name }).first()).toBeVisible();
  };
  await add("Add district", districtLgd, names.district);
  await page.getByRole("link", { name: names.district }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(names.district);
  await add("Add mandal", districtLgd + "1", names.mandal);
  await page.getByRole("link", { name: names.mandal }).click();
  await add("Add village", districtLgd + "11", names.village);

  // The public list used by registration forms includes the new district.
  const districts = await page.request.get(apiBase + "/masters/districts");
  expect(JSON.stringify(await districts.json())).toContain(names.district);

  // A duplicate code is refused with a readable message.
  await page.getByRole("button", { name: "Add village" }).click();
  const form = page.getByRole("form", { name: "Add village" });
  await form.getByLabel("LGD code").fill(districtLgd + "11");
  await form.getByLabel("Name (English)").fill("Another");
  await form.getByLabel("Name (Telugu)").fill("మరొకటి");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("That LGD code is already used.")).toBeVisible();
  await context.close();
});

test("the master data pages fit 360, 768 and 1440 px", async ({ browser }) => {
  const { context, page } = await actor(browser, admin);
  for (const width of [360, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ["geography", "categories", "operations", "documents", "crops", "reasons"]) {
      await page.goto("/admin/masters/" + path);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      expect(await overflowsHorizontally(page), `${path} at ${width}px`).toBe(false);
    }
  }
  await context.close();
});
