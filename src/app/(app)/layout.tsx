import { AppNav } from "@/components/Header";
import { CarSearchProvider, TopBar } from "@/components/CarSearch";
import { ToastProvider } from "@/components/Toast";
import { ConfirmProvider } from "@/components/ui/Confirm";
import { StaffGate } from "@/components/StaffGate";
import { PinProvider } from "@/components/ui/Pin";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <ConfirmProvider>
      <PinProvider>
      <CarSearchProvider>
        <AppNav />
        <div className="lg:pl-[216px] print:!pl-0">
          <StaffGate>
            <main className="mx-auto max-w-[1360px] has-[[data-wide]]:max-w-[2100px] px-4 pb-28 pt-4 sm:px-6 lg:px-8 lg:pb-12 lg:pt-5 print:!max-w-none print:!p-0">
              <TopBar />
              {children}
            </main>
          </StaffGate>
        </div>
      </CarSearchProvider>
      </PinProvider>
      </ConfirmProvider>
    </ToastProvider>
  );
}
