"use client";

import { login } from "./actions";
import { Button } from "../_components/button";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { useState } from "react";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "../_components/form";
import { Input } from "../_components/input";
import { PasswordInput } from "../_components/password-input";
import { SaveFeedbackLabel } from "../_components/save-feedback-label";
import { useSaveFeedback } from "~/hooks/use-save-feedback";
import { formSpacing } from "~/lib/form-spacing";
import { cn } from "~/lib/utils";
import { useRouter } from "next/navigation";
import posthog from "posthog-js";
import Link from "next/link";

const formSchema = z.object({
  email: z
    .string()
    .min(2, { message: "Email must be at least 2 characters" })
    .max(50)
    .email({ message: "Must be a valid email address" }),
  password: z
    .string()
    .min(8, { message: "Password must be at least 8 characters" }),
});

export default function LoginPage() {
  const [authError, setAuthError] = useState<string | null>(null);
  const feedback = useSaveFeedback();
  const router = useRouter();
  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      email: "",
      password: "",
    },
  });

  async function onSubmit(values: z.infer<typeof formSchema>) {
    setAuthError(null); // Clear any previous errors

    const formData = new FormData();
    formData.append("email", values.email);
    formData.append("password", values.password);

    feedback.start();
    try {
      const result = await login(formData);

      if (result?.error) {
        setAuthError(result.error);
        await feedback.settle("failed");
        return;
      }

      if (posthog.__loaded) {
        posthog.capture("user_logged_in", { login_method: "password" });
      }

      // Keep the spinner up until navigation replaces this page.
      router.push(result.redirectTo!);
      router.refresh();
    } catch {
      setAuthError("Couldn't log in. Try again.");
      await feedback.settle("failed");
    }
  }

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex shrink-0 items-center px-6 pt-6 sm:px-10 lg:px-12">
        <p className="font-lora text-2xl font-medium tracking-tight">Chptr</p>
      </header>
      <div className="flex min-h-0 flex-1 overflow-y-auto px-6 py-8 sm:px-10 lg:px-12">
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit(onSubmit)}
            className={cn("m-auto w-full max-w-sm", formSpacing.section)}
            autoComplete="on"
            method="POST"
          >
            <div className="w-full items-start text-left">
              <h1 className="font-lora text-3xl font-medium tracking-tight">
                Log in
              </h1>
            </div>
            <div className={formSpacing.stack}>
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel
                      htmlFor="email"
                      className="block text-sm font-medium"
                    >
                      Email
                    </FormLabel>
                    <FormControl>
                      <Input
                        placeholder="Email"
                        {...field}
                        onChange={(e) => {
                          field.onChange(e);
                          setAuthError(null);
                        }}
                        type="email"
                        name="email"
                        autoComplete="username"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel
                      htmlFor="password"
                      className="block text-sm font-medium"
                    >
                      Password
                    </FormLabel>
                    <FormControl>
                      <PasswordInput
                        placeholder="Password"
                        {...field}
                        onChange={(e) => {
                          field.onChange(e);
                          setAuthError(null);
                        }}
                        name="password"
                        id="password"
                        autoComplete="current-password"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {authError ? (
                <div className="text-sm text-red-600">{authError}</div>
              ) : null}
            </div>
            <div className={formSpacing.stack}>
              <Button
                type="submit"
                className="w-full py-2 text-sm font-medium disabled:opacity-100"
                disabled={feedback.state !== "idle"}
              >
                <SaveFeedbackLabel
                  state={feedback.state}
                  idleLabel="Log in"
                  savingLabel="Logging in"
                />
              </Button>
              <div className="w-full items-start text-left text-sm text-muted-foreground">
                Don&apos;t have an account?{" "}
                <Link href="/signup" className="text-primary hover:underline">
                  Sign up
                </Link>
              </div>
            </div>
          </form>
        </Form>
      </div>
      {/* <div className="flex flex-col items-start">
                <div className="items-start w-full mt-6 text-left text-sm text-muted-foreground">
                    Don&apos;t have an account?{" "}
                    <a href="/signup" className="text-primary hover:underline">
                        Sign up
                    </a>
                </div>
            </div> */}
    </div>
  );
}
