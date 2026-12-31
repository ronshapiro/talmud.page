import {isValidEmail} from "./email";

describe("isValidEmail", () => {
  test.each([
    "ron@example.com",
    "first.last+tag@sub.domain.co.il",
    "  user@talmud.page  ",
  ])("accepts valid email %p", email => {
    expect(isValidEmail(email)).toBe(true);
  });

  test.each([
    "",
    "   ",
    "ron",
    "ron@",
    "@example.com",
    "ron@localhost",
    "ron@example.c",
    "ron..shapiro@example.com",
    ".ron@example.com",
    "ron.@example.com",
    "ron@.example.com",
    "ron@example.com.",
    "ron@-example.com",
    "ron@example.com-",
    "ron shapiro@example.com",
    "a@b@c.com",
    undefined,
    123,
  ])("rejects invalid email %p", email => {
    expect(isValidEmail(email)).toBe(false);
  });
});
