// Copyright (c) 2026 wujiesixing. Distributed under the MIT License.
#property strict
#property version "2.00"
#property indicator_chart_window
#property indicator_buffers 0

const string ReaderVersion = "2.00";
const string Exchange = "MetaTraderAnalyzerBridge\\";
const int TimerIntervalMs = 50;
const uint IdlePollMs = 250;
const uint HeartbeatIntervalMs = 4000;
const uint HistorySliceMs = 25;
const int HistoryBatchSize = 64;
const int MaxPageRows = 2000;
const ulong MaxPageBytes = 1024 * 1024;
const uint ReplyLifetimeMs = 30000;
const uint ExportLifetimeMs = 300000;

int readerLock = INVALID_HANDLE;
int snapshotFile = INVALID_HANDLE;
string lastRequest = "";
string snapshotLogin = "";
string snapshotServer = "";
string snapshotCurrency = "";
double snapshotBalance = 0;
double snapshotCredit = 0;
string snapshotDraft = "";
datetime requestSince = 0;
datetime snapshotSince = 0;
int requestSeq = 0;
int snapshotSeq = 0;
int pageRows = 0;
int historyCount = 0;
int closedCount = 0;
int closedSent = 0;
int positionsSent = 0;
int openCount = 0;
int nextOrder = 0;
bool exporting = false;
bool hasHeartbeat = false;
bool heartbeatConnected = false;
string heartbeatLogin = "";
string heartbeatServer = "";
int heartbeatHistoryCount = -1;
int heartbeatOpenCount = -1;
double heartbeatBalance = 0;
double heartbeatCredit = 0;
bool hasReply = false;
uint heartbeatAt = 0;
uint replyAt = 0;
uint lastPoll = 0;
uint exportAt = 0;

string JsonString(const string text)
{
   int len = StringLen(text);
   bool needsEscape = false;
   for(int i = 0; i < len; ++i)
   {
      ushort character = StringGetCharacter(text, i);
      if(character == 34 || character == 92 || character < 32)
      {
         needsEscape = true;
         break;
      }
   }
   if(!needsEscape)
      return "\"" + text + "\"";
   string result = "\"";
   for(int i = 0; i < len; ++i)
   {
      ushort character = StringGetCharacter(text, i);
      if(character == 34 || character == 92)
         result += "\\" + ShortToString(character);
      else if(character < 32)
         result += StringFormat("\\u%04X", (uint)character);
      else
         result += ShortToString(character);
   }
   return result + "\"";
}

string JsonNumber(const double value)
{
   return MathIsValidNumber(value) ? DoubleToString(value, 16) : "null";
}

string AccountEnvelope(const bool connected, const string login, const string server)
{
   string envelope = "{\"format\":\"metatrader-analyzer-mt4\",\"version\":1"
                     ",\"readerVersion\":" + JsonString(ReaderVersion) +
                     ",\"terminal\":" + JsonString(TerminalInfoString(TERMINAL_PATH)) +
                     ",\"dataPath\":" + JsonString(TerminalInfoString(TERMINAL_DATA_PATH)) +
                     ",\"connected\":" + (connected ? "true" : "false") + ",\"account\":";
   if(!connected || login == "" || server == "")
      return envelope + "null";
   return envelope + "{\"login\":" + JsonString(login) +
          ",\"server\":" + JsonString(server) +
          ",\"company\":" + JsonString(AccountCompany()) +
          ",\"currency\":" + JsonString(AccountCurrency()) +
          ",\"balance\":" + JsonNumber(AccountBalance()) +
          ",\"credit\":" + JsonNumber(AccountCredit()) +
          ",\"equity\":" + JsonNumber(AccountEquity()) +
          ",\"profit\":" + JsonNumber(AccountProfit()) + "}" +
          ",\"historyCount\":" + IntegerToString(OrdersHistoryTotal()) +
          ",\"openCount\":" + IntegerToString(OrdersTotal());
}

// The bridge acknowledges a consumed page by replacing request.txt with
// the same nonce and since, and exactly the next page number.
string RequestNonce()
{
   int file = FileOpen(Exchange + "request.txt", FILE_READ | FILE_TXT | FILE_ANSI, 0, CP_UTF8);
   if(file == INVALID_HANDLE)
      return "";
   string raw = "";
   if(FileSize(file) <= 52)
      raw = FileReadString(file);
   FileClose(file);
   string fields[];
   if(StringSplit(raw, ':', fields) != 3 || StringLen(fields[0]) != 32 ||
      StringLen(fields[1]) < 1 || StringLen(fields[1]) > 10 ||
      StringLen(fields[2]) < 1 || StringLen(fields[2]) > 5)
      return "";
   for(int f = 0; f < 3; ++f)
   {
      for(int j = 0; j < StringLen(fields[f]); ++j)
      {
         ushort ch = StringGetCharacter(fields[f], j);
         if(!(ch >= '0' && ch <= '9') && !(f == 0 && ch >= 'a' && ch <= 'f'))
            return "";
      }
   }
   requestSince = (datetime)StringToInteger(fields[1]);
   requestSeq = (int)StringToInteger(fields[2]);
   return fields[0];
}

bool PublishHeartbeat(const bool connected, const string login, const string server)
{
   string draft = Exchange + "account.tmp";
   int file = FileOpen(draft, FILE_WRITE | FILE_TXT | FILE_ANSI, 0, CP_UTF8);
   if(file == INVALID_HANDLE)
      return false;
   bool written = FileWriteString(file, AccountEnvelope(connected, login, server) + "}") > 0;
   FileClose(file);
   bool published = written && FileMove(draft, 0, Exchange + "account.json", FILE_REWRITE);
   if(!published)
      FileDelete(draft);
   return published;
}

string Milliseconds(const datetime stamp)
{
   return stamp > 0 ? IntegerToString((long)stamp * 1000) : "null";
}

string SelectedOrderJson(const int type, const datetime openTime, const datetime closeTime)
{
   // The bridge splits these rows into mt4.closed.1 and positions.1.
   return "[" + JsonString(IntegerToString(OrderTicket())) + "," + IntegerToString(type) +
          "," + Milliseconds(openTime) + "," + Milliseconds(closeTime) +
          "," + JsonString(OrderSymbol()) + "," + JsonNumber(OrderLots()) +
          "," + JsonNumber(OrderOpenPrice()) + "," + JsonNumber(OrderClosePrice()) +
          "," + JsonNumber(OrderProfit()) + "," + JsonNumber(OrderCommission()) +
          "," + JsonNumber(OrderSwap()) +
          "," + JsonString(OrderMagicNumber() == 0 ? "" : IntegerToString(OrderMagicNumber())) +
          "," + JsonString(OrderComment()) + "]";
}

bool SameHistory()
{
   return IsConnected() && IntegerToString(AccountNumber()) == snapshotLogin &&
          AccountServer() == snapshotServer && AccountCurrency() == snapshotCurrency &&
          AccountBalance() == snapshotBalance && AccountCredit() == snapshotCredit &&
          OrdersHistoryTotal() == historyCount && OrdersTotal() == openCount;
}

void DiscardHistory()
{
   if(snapshotFile != INVALID_HANDLE)
   {
      FileClose(snapshotFile);
      snapshotFile = INVALID_HANDLE;
   }
   FileDelete(snapshotDraft);
   FileDelete(Exchange + "snapshot.json");
   exporting = false;
   hasReply = false;
}

bool WriteHistory(const string text)
{
   return FileWriteString(snapshotFile, text) > 0 && FileTell(snapshotFile) <= MaxPageBytes;
}

bool BeginPage()
{
   pageRows = 0;
   snapshotFile = FileOpen(snapshotDraft, FILE_WRITE | FILE_TXT | FILE_ANSI, 0, CP_UTF8);
   return snapshotFile != INVALID_HANDLE &&
          WriteHistory(AccountEnvelope(true, snapshotLogin, snapshotServer) +
                       ",\"nonce\":" + JsonString(lastRequest) +
                       ",\"seq\":" + IntegerToString(snapshotSeq) +
                       ",\"since\":" + IntegerToString((long)snapshotSince) +
                       ",\"rows\":[");
}

void BeginHistory(const string login, const string server)
{
   snapshotLogin = login;
   snapshotServer = server;
   snapshotCurrency = AccountCurrency();
   snapshotBalance = AccountBalance();
   snapshotCredit = AccountCredit();
   snapshotSince = requestSince;
   historyCount = OrdersHistoryTotal();
   openCount = OrdersTotal();
   closedCount = closedSent = positionsSent = nextOrder = snapshotSeq = 0;
   exportAt = GetTickCount();
   exporting = true;
   if(!BeginPage())
      DiscardHistory();
}

bool PublishPage(const bool done)
{
   if(RequestNonce() != lastRequest || requestSeq != snapshotSeq || requestSince != snapshotSince ||
      !SameHistory() ||
      !WriteHistory("],\"scanned\":" + IntegerToString(nextOrder) +
                    ",\"closedTotal\":" + IntegerToString(closedCount) +
                    ",\"closedSent\":" + IntegerToString(closedSent) +
                    ",\"positionsSent\":" + IntegerToString(positionsSent) +
                    ",\"last\":" + (done ? "true" : "false") + "}"))
      return false;
   FileClose(snapshotFile);
   snapshotFile = INVALID_HANDLE;
   if(!FileMove(snapshotDraft, 0, Exchange + "snapshot.json", FILE_REWRITE))
      return false;
   hasReply = true;
   exporting = !done;
   replyAt = GetTickCount();
   return true;
}

bool ContinueHistory()
{
   uint started = GetTickCount();
   string chunk = "";
   int buffered = 0;
   int total = historyCount + openCount;
   while(nextOrder < total)
   {
      if((uint)(GetTickCount() - started) >= HistorySliceMs)
         break;
      bool historical = nextOrder < historyCount;
      int index = historical ? nextOrder : nextOrder - historyCount;
      if(!OrderSelect(index, SELECT_BY_POS, historical ? MODE_HISTORY : MODE_TRADES))
         return false;
      int orderType = OrderType();
      bool cash = historical && (orderType == 6 || orderType == 7);
      if(!cash && orderType != OP_BUY && orderType != OP_SELL)
      {
         ++nextOrder; // Cancelled or pending order.
         continue;
      }
      datetime closed = OrderCloseTime();
      datetime opened = OrderOpenTime();
      if(cash && opened == 0)
         opened = closed;
      if(opened <= 0 || (!cash && historical != (closed > 0)))
         return false;
      datetime settled = closed > 0 ? closed : opened;
      if(historical && settled < snapshotSince)
      {
         ++nextOrder;
         ++closedCount;
         continue;
      }
      string row = SelectedOrderJson(orderType, opened, closed);
      // Three bytes per UTF-16 code unit bound the UTF-8 payload. Reserve
      // space for the footer. Retry a deferred row on the next page.
      if(FileTell(snapshotFile) + (ulong)(3 * (StringLen(chunk) + StringLen(row) + 1) + 256) > MaxPageBytes)
         return pageRows > 0 && (buffered == 0 || WriteHistory(chunk)) && PublishPage(false);
      chunk += (pageRows == 0 ? "" : ",") + row;
      ++pageRows;
      ++nextOrder;
      if(historical)
      {
         ++closedCount;
         ++closedSent;
      }
      else
         ++positionsSent;
      if(++buffered >= HistoryBatchSize)
      {
         if(!WriteHistory(chunk))
            return false;
         chunk = "";
         buffered = 0;
      }
      if(pageRows >= MaxPageRows)
         break;
   }
   if(buffered > 0 && !WriteHistory(chunk))
      return false;
   if(nextOrder == total || pageRows >= MaxPageRows)
      return PublishPage(nextOrder == total);
   return true;
}

int OnInit()
{
   readerLock = FileOpen(Exchange + "reader.lock", FILE_WRITE | FILE_BIN);
   if(readerLock == INVALID_HANDLE)
   {
      Print("MetaTrader Analyzer reader already active, or the terminal cannot open its data folder.");
      return INIT_FAILED;
   }
   snapshotDraft = Exchange + "snapshot.tmp";
   lastRequest = RequestNonce();
   FileDelete(Exchange + "account.json");
   FileDelete(Exchange + "snapshot.json");
   FileDelete(snapshotDraft);
   hasHeartbeat = false;
   hasReply = false;
   if(!EventSetMillisecondTimer(TimerIntervalMs))
      return INIT_FAILED;
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   if(readerLock == INVALID_HANDLE)
      return;
   DiscardHistory();
   FileDelete(Exchange + "account.json");
   FileDelete(Exchange + "snapshot.json");
   FileClose(readerLock);
   readerLock = INVALID_HANDLE;
}

void OnTimer()
{
   uint now = GetTickCount();
   bool connected = IsConnected();
   int account = connected ? AccountNumber() : 0;
   string login = account > 0 ? IntegerToString(account) : "";
   string server = connected ? AccountServer() : "";
   bool canRead = login != "" && server != "";
   int curHistoryCount = canRead ? OrdersHistoryTotal() : -1;
   int curOpenCount = canRead ? OrdersTotal() : -1;
   double balance = canRead ? AccountBalance() : 0;
   double credit = canRead ? AccountCredit() : 0;
   if(!hasHeartbeat || connected != heartbeatConnected || login != heartbeatLogin || server != heartbeatServer ||
      curHistoryCount != heartbeatHistoryCount || curOpenCount != heartbeatOpenCount ||
      balance != heartbeatBalance || credit != heartbeatCredit ||
      (uint)(now - heartbeatAt) >= HeartbeatIntervalMs)
   {
      hasHeartbeat = PublishHeartbeat(connected, login, server);
      heartbeatConnected = connected;
      heartbeatLogin = login;
      heartbeatServer = server;
      heartbeatHistoryCount = curHistoryCount;
      heartbeatOpenCount = curOpenCount;
      heartbeatBalance = balance;
      heartbeatCredit = credit;
      heartbeatAt = now;
   }

   if(!exporting && !hasReply && (uint)(now - lastPoll) < IdlePollMs)
      return;
   lastPoll = now;
   string nonce = RequestNonce();
   if((exporting || hasReply) &&
      (nonce != lastRequest || !SameHistory() || (uint)(now - exportAt) >= ExportLifetimeMs ||
       (hasReply && (uint)(now - replyAt) >= ReplyLifetimeMs)))
      DiscardHistory();

   if(nonce != "" && nonce != lastRequest)
   {
      lastRequest = nonce;
      if(canRead && requestSeq == 0)
         BeginHistory(login, server);
   }
   else if(exporting && hasReply && requestSeq == snapshotSeq + 1 && requestSince == snapshotSince)
   {
      hasReply = false;
      ++snapshotSeq;
      if(!BeginPage())
         DiscardHistory();
   }
   if(exporting && !hasReply && !ContinueHistory())
      DiscardHistory();
}

int OnCalculate(const int rates_total, const int prev_calculated, const datetime &time[],
                const double &open[], const double &high[], const double &low[], const double &close[],
                const long &tick_volume[], const long &volume[], const int &spread[])
{
   return rates_total;
}
