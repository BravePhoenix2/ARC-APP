"use client";

import { type ComponentProps, type ReactNode } from "react";
import { PrivyProvider } from "@privy-io/react-auth";
import { WagmiProvider as PrivyWagmiProvider } from "@privy-io/wagmi";
import { WagmiProvider } from "wagmi";
import { privyWagmiConfig, wagmiConfig } from "@/lib/wagmiConfig";
import { arcChain } from "@/lib/arcConfig";
import { privyAppId, privyClientId } from "@/lib/privyClient";
import PrivyAuthProvider, { UnconfiguredPrivyAuthProvider } from "@/components/PrivyAuthProvider";
import PrivyTransactionProvider from "@/components/PrivyTransactionProvider";
import { AppAccessGate } from "@/components/AppEntry";

const privyConfig = {
  loginMethods: ["email"],
  supportedChains: [arcChain],
  defaultChain: arcChain,
  embeddedWallets: { ethereum: { createOnLogin: "users-without-wallets" }, showWalletUIs: true, priceDisplay: { primary: "native-token", secondary: null } },
  externalWallets: { disableAllExternalWallets: true },
  appearance: {
    theme: "dark",
    accentColor: "#F14B94",
    walletChainType: "ethereum-only",
    logo: "/brand/artic-wordmark-dark.svg",
  },
} satisfies NonNullable<ComponentProps<typeof PrivyProvider>["config"]>;

export default function WalletProviders({ children }: { children: ReactNode }) {
  if (privyAppId) {
    return <PrivyProvider appId={privyAppId} clientId={privyClientId} config={privyConfig}>
      <PrivyWagmiProvider config={privyWagmiConfig}>
        <PrivyAuthProvider><PrivyTransactionProvider><AppAccessGate>{children}</AppAccessGate></PrivyTransactionProvider></PrivyAuthProvider>
      </PrivyWagmiProvider>
    </PrivyProvider>;
  }

  return <WagmiProvider config={wagmiConfig}>
    <UnconfiguredPrivyAuthProvider><AppAccessGate>{children}</AppAccessGate></UnconfiguredPrivyAuthProvider>
  </WagmiProvider>;
}
