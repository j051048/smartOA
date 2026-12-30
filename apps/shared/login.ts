export type LoginChallenge = { passwordChangeRequired?: true; otpRequired?: true }
export type LoginResponse<T> = LoginChallenge | { user: T; token: string }
