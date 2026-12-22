import { describe, it, expect } from "vitest";
import {
  getAgeFromDob,
  isMinor,
  validateDocumentFile,
  GPA_MIN,
  GPA_MAX,
  RATE_MIN_CENTS,
  RATE_MAX_CENTS,
  BIO_MAX_LENGTH,
  MAX_FILE_SIZE_BYTES,
  emailSchema,
  passwordSchema,
  phoneSchema,
  nameSchema,
  dobSchema,
} from "@/records/lib/validations/common";

describe("getAgeFromDob", () => {
  it("calculates age correctly for an adult", () => {
    const dob = new Date("2000-01-01");
    const age = getAgeFromDob(dob);
    expect(age).toBeGreaterThanOrEqual(25);
  });

  it("calculates age correctly for a minor", () => {
    const today = new Date();
    const minorDob = new Date(today.getFullYear() - 16, today.getMonth(), today.getDate());
    expect(getAgeFromDob(minorDob)).toBe(16);
  });

  it("handles birthday not yet occurred this year", () => {
    const today = new Date();
    const dob = new Date(today.getFullYear() - 20, today.getMonth() + 1, today.getDate());
    expect(getAgeFromDob(dob)).toBe(19);
  });
});

describe("isMinor", () => {
  it("returns true for someone under 18", () => {
    const today = new Date();
    const dob = new Date(today.getFullYear() - 16, today.getMonth(), today.getDate());
    expect(isMinor(dob)).toBe(true);
  });

  it("returns false for someone 18 or older", () => {
    const today = new Date();
    const dob = new Date(today.getFullYear() - 18, today.getMonth(), today.getDate());
    expect(isMinor(dob)).toBe(false);
  });
});

describe("validateDocumentFile", () => {
  function createMockFile(name: string, size: number, type: string): File {
    const blob = new Blob(["x".repeat(Math.min(size, 100))], { type });
    Object.defineProperty(blob, "size", { value: size });
    Object.defineProperty(blob, "name", { value: name });
    return blob as File;
  }

  it("accepts a valid PDF", () => {
    const file = createMockFile("transcript.pdf", 1024, "application/pdf");
    expect(validateDocumentFile(file)).toBeNull();
  });

  it("accepts a valid JPEG", () => {
    const file = createMockFile("id.jpg", 2048, "image/jpeg");
    expect(validateDocumentFile(file)).toBeNull();
  });

  it("accepts a valid PNG", () => {
    const file = createMockFile("id.png", 2048, "image/png");
    expect(validateDocumentFile(file)).toBeNull();
  });

  it("rejects files over 10MB", () => {
    const file = createMockFile("big.pdf", MAX_FILE_SIZE_BYTES + 1, "application/pdf");
    expect(validateDocumentFile(file)).toBe("File size must be 10MB or less");
  });

  it("rejects unsupported file types", () => {
    const file = createMockFile(
      "doc.docx",
      1024,
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(validateDocumentFile(file)).toBe("Only PDF, JPEG, and PNG files are accepted");
  });

  it("accepts HEIC files (converted client-side before upload)", () => {
    const file = createMockFile("photo.heic", 2048, "image/heic");
    expect(validateDocumentFile(file)).toBeNull();
  });

  it("accepts HEIF files", () => {
    const file = createMockFile("photo.heif", 2048, "image/heif");
    expect(validateDocumentFile(file)).toBeNull();
  });

  it("accepts empty-MIME files with known image extension", () => {
    const file = createMockFile("photo.jpg", 2048, "");
    expect(validateDocumentFile(file)).toBeNull();
  });

  it("accepts empty-MIME PDF", () => {
    const file = createMockFile("transcript.pdf", 2048, "");
    expect(validateDocumentFile(file)).toBeNull();
  });

  it("accepts empty-MIME HEIC extension", () => {
    const file = createMockFile("IMG_0001.heic", 2048, "");
    expect(validateDocumentFile(file)).toBeNull();
  });

  it("rejects empty-MIME with unknown extension", () => {
    const file = createMockFile("archive.zip", 2048, "");
    expect(validateDocumentFile(file)).toBe("Only PDF, JPEG, and PNG files are accepted");
  });
});

describe("Constants are correct", () => {
  it("GPA_MIN is 3.0", () => {
    expect(GPA_MIN).toBe(3.0);
  });

  it("GPA_MAX is 4.0", () => {
    expect(GPA_MAX).toBe(4.0);
  });

  it("RATE_MIN_CENTS is 500 ($5)", () => {
    expect(RATE_MIN_CENTS).toBe(500);
  });

  it("RATE_MAX_CENTS is 50000 ($500)", () => {
    expect(RATE_MAX_CENTS).toBe(50000);
  });

  it("BIO_MAX_LENGTH is 300", () => {
    expect(BIO_MAX_LENGTH).toBe(300);
  });
});

describe("emailSchema", () => {
  it("accepts valid emails", () => {
    expect(emailSchema.safeParse("user@example.com").success).toBe(true);
  });

  it("rejects invalid emails", () => {
    expect(emailSchema.safeParse("not-an-email").success).toBe(false);
  });
});

describe("passwordSchema", () => {
  it("accepts valid passwords", () => {
    expect(passwordSchema.safeParse("securepass").success).toBe(true);
  });

  it("rejects passwords shorter than 8 characters", () => {
    expect(passwordSchema.safeParse("short").success).toBe(false);
  });
});

describe("phoneSchema", () => {
  it("accepts valid phone numbers", () => {
    expect(phoneSchema.safeParse("1234567890").success).toBe(true);
    expect(phoneSchema.safeParse("+1 (555) 123-4567").success).toBe(true);
  });

  it("rejects invalid phone numbers", () => {
    expect(phoneSchema.safeParse("abc").success).toBe(false);
  });
});

describe("nameSchema", () => {
  it("accepts valid names", () => {
    expect(nameSchema.safeParse("Walter").success).toBe(true);
  });

  it("rejects empty names", () => {
    expect(nameSchema.safeParse("").success).toBe(false);
  });
});

describe("dobSchema", () => {
  it("accepts valid DOBs (old enough)", () => {
    expect(dobSchema.safeParse("2000-01-01").success).toBe(true);
  });

  it("rejects DOBs that make the user too young", () => {
    const today = new Date();
    const tooYoung = new Date(today.getFullYear() - 10, 0, 1);
    expect(dobSchema.safeParse(tooYoung.toISOString().split("T")[0]).success).toBe(false);
  });
});
