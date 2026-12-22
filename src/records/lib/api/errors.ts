import { NextResponse } from "next/server";

type ApiErrorBody = {
  error: string;
  messageKey: string;
};

function apiErrorBody(error: string, messageKey: string): ApiErrorBody {
  return { error, messageKey };
}

function apiError(
  error: string,
  messageKey: string,
  init: ResponseInit = {},
): NextResponse<ApiErrorBody> {
  return NextResponse.json(apiErrorBody(error, messageKey), init);
}

export { apiError, apiErrorBody };
export type { ApiErrorBody };
