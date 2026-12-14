// Copyright (c) 2026 wujiesixing. Distributed under the MIT License.
#property strict
#property version "1.40"
#property indicator_chart_window
#property indicator_buffers 0

const string ReaderVersion = "1.40";
const string Exchange = "MetaTraderAnalyzerBridge\\";
const int TimerIntervalMs = 50;
const uint HeartbeatIntervalMs = 1500;
const uint HistorySliceMs = 40;
const int HistoryBatchSize = 64;
const uint ReplyLifetimeMs = 10000;
const ulong MaxSnapshotBytes = 32 * 1024 * 1024;

int readerLock = INVALID_HANDLE;
int snapshotFile = INVALID_HANDLE;
string lastRequest = "";
string snapshotLogin = "";
string snapshotServer = "";
string snapshotDraft = "";
datetime requestSince = 0;
datetime snapshotSince = 0;
int historyCount = 0;
int closedCount = 0;
int openCount = 0;
int nextOrder = 0;
bool firstOrder = true;
bool hasHeartbeat = false;
bool heartbeatConnected = false;
string heartbeatLogin = "";
string heartbeatServer = "";
int heartbeatHistoryCount = -1;
int heartbeatOpenCount = -1;
bool hasReply = false;
uint heartbeatAt = 0;
uint replyAt = 0;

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
          ",\"equity\":" + JsonNumber(AccountEquity()) +
          ",\"profit\":" + JsonNumber(AccountProfit()) + "}" +
          ",\"historyCount\":" + IntegerToString(OrdersHistoryTotal()) +
          ",\"openCount\":" + IntegerToString(OrdersTotal());
}

string RequestNonce()
{
   requestSince = 0;
   int file = FileOpen(Exchange + "request.txt", FILE_READ | FILE_TXT | FILE_ANSI, 0, CP_UTF8);
   if(file == INVALID_HANDLE)
      return "";
   string raw = "";
   ulong size = FileSize(file);
   if(size >= 32 && size <= 48)
      raw = FileReadString(file);
   FileClose(file);
   int len = StringLen(raw);
   if(len < 32)
      return "";
   string nonce = StringSubstr(raw, 0, 32);
   for(int i = 0; i < 32; ++i)
   {
      ushort character = StringGetCharacter(nonce, i);
      if(!(character >= '0' && character <= '9') && !(character >= 'a' && character <= 'f'))
         return "";
   }
   if(len > 32)
   {
      if(StringGetCharacter(raw, 32) != ':')
         return "";
      string sincePart = StringSubstr(raw, 33);
      int sinceLen = StringLen(sincePart);
      if(sinceLen < 1 || sinceLen > 10)
         return "";
      for(int j = 0; j < sinceLen; ++j)
      {
         ushort digit = StringGetCharacter(sincePart, j);
         if(digit < '0' || digit > '9')
            return "";
      }
      long parsed = StringToInteger(sincePart);
      if(parsed <= 0)
         return "";
      requestSince = (datetime)parsed;
   }
   return nonce;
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

string Timestamp(const datetime time)
{
   return time > 0 ? TimeToString(time, TIME_DATE | TIME_SECONDS) : "";
}

string SelectedOrderJson(const int type)
{
   datetime openTime = OrderOpenTime();
   const datetime closeTime = OrderCloseTime();
   if((type == 6 || type == 7) && openTime == 0)
      openTime = closeTime;
   return "{\"ticket\":" + JsonString(IntegerToString(OrderTicket())) +
          ",\"type\":" + IntegerToString(type) +
          ",\"openTime\":" + JsonString(Timestamp(openTime)) +
          ",\"closeTime\":" + JsonString(Timestamp(closeTime)) +
          ",\"symbol\":" + JsonString(OrderSymbol()) +
          ",\"volume\":" + JsonNumber(OrderLots()) +
          ",\"openPrice\":" + JsonNumber(OrderOpenPrice()) +
          ",\"closePrice\":" + JsonNumber(OrderClosePrice()) +
          ",\"profit\":" + JsonNumber(OrderProfit()) +
          ",\"commission\":" + JsonNumber(OrderCommission()) +
          ",\"swap\":" + JsonNumber(OrderSwap()) +
          ",\"magic\":" + JsonString(OrderMagicNumber() == 0 ? "" : IntegerToString(OrderMagicNumber())) +
          ",\"comment\":" + JsonString(OrderComment()) + "}";
}

bool WriteHistory(const string text)
{
   return FileWriteString(snapshotFile, text) > 0 && FileTell(snapshotFile) <= MaxSnapshotBytes;
}

void DiscardHistory()
{
   if(snapshotFile != INVALID_HANDLE)
   {
      FileClose(snapshotFile);
      snapshotFile = INVALID_HANDLE;
   }
   FileDelete(snapshotDraft);
}

void BeginHistory(const string login, const string server)
{
   snapshotLogin = login;
   snapshotServer = server;
   snapshotSince = requestSince;
   historyCount = OrdersHistoryTotal();
   closedCount = 0;
   openCount = OrdersTotal();
   nextOrder = 0;
   firstOrder = true;
   snapshotFile = FileOpen(snapshotDraft, FILE_WRITE | FILE_TXT | FILE_ANSI, 0, CP_UTF8);
   if(snapshotFile == INVALID_HANDLE)
      return;
   string modeHeader = snapshotSince > 0
      ? ",\"mode\":\"delta\",\"since\":" + IntegerToString((long)snapshotSince)
      : ",\"mode\":\"full\"";
   if(!WriteHistory(AccountEnvelope(true, login, server) +
                    ",\"nonce\":" + JsonString(lastRequest) +
                    modeHeader +
                    ",\"historyTotal\":" + IntegerToString(historyCount) +
                    ",\"orders\":["))
      DiscardHistory();
}

bool SameHistory()
{
   return IsConnected() && IntegerToString(AccountNumber()) == snapshotLogin &&
          AccountServer() == snapshotServer && OrdersHistoryTotal() == historyCount &&
          OrdersTotal() == openCount;
}

void ContinueHistory()
{
   if(!SameHistory())
   {
      DiscardHistory();
      return;
   }
   uint started = GetTickCount();
   string chunk = "";
   int buffered = 0;
   do
   {
      if(nextOrder == historyCount + openCount)
      {
         if(buffered > 0)
         {
            if(!WriteHistory(chunk))
            {
               DiscardHistory();
               return;
            }
            chunk = "";
            buffered = 0;
         }
         if(!SameHistory() || RequestNonce() != lastRequest || !WriteHistory("],\"closedTotal\":" + IntegerToString(closedCount) + "}"))
         {
            DiscardHistory();
            return;
         }
         FileClose(snapshotFile);
         snapshotFile = INVALID_HANDLE;
         if(FileMove(snapshotDraft, 0, Exchange + "snapshot.json", FILE_REWRITE))
         {
            hasReply = true;
            replyAt = GetTickCount();
         }
         else
            DiscardHistory();
         return;
      }
      bool historical = nextOrder < historyCount;
      int index = historical ? nextOrder : nextOrder - historyCount;
      ++nextOrder;
      if(!OrderSelect(index, SELECT_BY_POS, historical ? MODE_HISTORY : MODE_TRADES))
      {
         DiscardHistory();
         return;
      }
      int orderType = OrderType();
      bool marketOrder = orderType == OP_BUY || orderType == OP_SELL;
      // The history pool also contains account balance and credit entries.
      bool cashEntry = historical && (orderType == 6 || orderType == 7);
      if(!marketOrder && !cashEntry)
         continue;
      // Count exported history across the entire selection, excluding cancelled pending orders.
      if(historical)
         ++closedCount;
      if(historical && snapshotSince > 0)
      {
         datetime closeTime = OrderCloseTime();
         datetime openTime = OrderOpenTime();
         if(closeTime < snapshotSince && openTime < snapshotSince)
            continue;
      }
      chunk += (firstOrder ? "" : ",") + SelectedOrderJson(orderType);
      firstOrder = false;
      ++buffered;
      if(buffered >= HistoryBatchSize)
      {
         if(!WriteHistory(chunk))
         {
            DiscardHistory();
            return;
         }
         chunk = "";
         buffered = 0;
      }
   }
   while((uint)(GetTickCount() - started) < HistorySliceMs);
   if(buffered > 0 && !WriteHistory(chunk))
      DiscardHistory();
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
   string server = account > 0 ? AccountServer() : "";
   bool canRead = login != "" && server != "";
   string nonce = RequestNonce();
   if(hasReply && (!canRead || nonce != lastRequest || (uint)(now - replyAt) >= ReplyLifetimeMs))
   {
      FileDelete(Exchange + "snapshot.json");
      hasReply = false;
   }

   int curHistoryCount = canRead ? OrdersHistoryTotal() : -1;
   int curOpenCount = canRead ? OrdersTotal() : -1;
   if(!hasHeartbeat || connected != heartbeatConnected || login != heartbeatLogin || server != heartbeatServer ||
      curHistoryCount != heartbeatHistoryCount || curOpenCount != heartbeatOpenCount ||
      (uint)(now - heartbeatAt) >= HeartbeatIntervalMs)
   {
      hasHeartbeat = PublishHeartbeat(connected, login, server);
      heartbeatConnected = connected;
      heartbeatLogin = login;
      heartbeatServer = server;
      heartbeatHistoryCount = curHistoryCount;
      heartbeatOpenCount = curOpenCount;
      heartbeatAt = now;
   }
   if(!canRead)
   {
      if(snapshotFile != INVALID_HANDLE)
         DiscardHistory();
      if(nonce != "")
         lastRequest = nonce; // A new request is required after reconnecting.
      return;
   }
   if(nonce != lastRequest && snapshotFile != INVALID_HANDLE)
      DiscardHistory();
   if(nonce != "" && nonce != lastRequest)
   {
      lastRequest = nonce;
      BeginHistory(login, server);
   }
   if(snapshotFile != INVALID_HANDLE)
      ContinueHistory();
}

int OnCalculate(const int rates_total, const int prev_calculated, const datetime &time[],
                const double &open[], const double &high[], const double &low[], const double &close[],
                const long &tick_volume[], const long &volume[], const int &spread[])
{
   return rates_total;
}
