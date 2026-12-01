import { ConsoleOtpSender, FixedOtpGenerator, type OtpOptions } from "@opencloudcms/core";

/**
 * Storefront customers for local development only. Off unless `OPENCLOUDCMS_DEV_OTP=1` is set (the `dev` script
 * sets it), and never with `NODE_ENV=production`: then every code is 123456 and is printed in the server log
 * instead of being sent. To run the storefront for real, plug a real SMS / email sender into `otp.senders`
 * (and leave `otp.generator` to its random default) instead of using this.
 */
export function devStorefront(env: NodeJS.ProcessEnv): { auth: { storefront: { enabled: boolean } }; otp: OtpOptions | undefined } {
  const on = env.OPENCLOUDCMS_DEV_OTP === "1" && env.NODE_ENV !== "production";
  if (!on) return { auth: { storefront: { enabled: false } }, otp: undefined };
  return {
    auth: { storefront: { enabled: true } },
    otp: { generator: new FixedOtpGenerator("123456"), senders: { sms: new ConsoleOtpSender(), email: new ConsoleOtpSender() } },
  };
}
